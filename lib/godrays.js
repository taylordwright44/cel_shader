// Screen-space light shafts ("god rays") from the sun, after the occluder-mask + radial-blur technique (Mitchell, GPU
// Gems 3 ch. 13; Kodeco's URP renderer feature). Three passes, all through three (TSL), no geometry drawn:
//
//   mask      half resolution: the fraction of a pixel's 2 × 2 full-resolution depth samples that are sky (depth at the
//             far plane), times an analytic sun: a disc plus a halo falling off around it (without the halo only lines
//             through the 2° disc carry light and the shafts are a few pixels long). The
//             depth buffer IS the occluder silhouette: everything that is not sky blocks the sun.
//   blur      half resolution: per pixel, `samples` taps of the mask along the line toward the sun's screen position,
//             weights decay^i (default 1), normalised: the weighted mean of the mask along that line.
//   composite full resolution: the scene's linear output + the blur (bilinear) × sun radiance × intensity × fade
//             × (1 − exp(−view distance / distance)) (sky pixels: 1; a near surface gets little in-scattering).
//             Fade: 0 when the sun is more than ~80° off the view direction (its screen position runs away to
//             infinity, and behind the camera it mirrors), and below the horizon.
//
// Limits (screen space): occluders off screen cast no shafts; shafts only radiate from the sun's screen position
// (no depth: they show wherever sky shows near the sun); lamps are not light sources here.
//
// Linear HDR in, linear HDR out (`output`): the display applies exposure and tone mapping after it.

import * as THREE from 'three/webgpu';
import { Fn, texture, screenUV, screenCoordinate, uniform, vec2, vec3, vec4, float, Loop, int, smoothstep, dot, normalize, max, step, interleavedGradientNoise } from 'three/tsl';

export class GodRays {

	/**
	 * depthTexture: the scene depth (THREE.DepthTexture, full resolution); source: linear HDR (THREE texture, same size);
	 * reversed: reversed-Z depth (sky = 0).
	 */
	// skyAlpha: the source's alpha is how open the sky is (1 − cloud cover, say): the mask's sky counts that much
	constructor( { depthTexture, source, width, height, reversed = false, skyAlpha = false } ) {

		this.enabled = true;
		this.width = width; this.height = height;
		this.uSunDir = uniform( new THREE.Vector3( 0, 1, 0 ) );
		this.uSunE = uniform( new THREE.Vector3( 0, 0, 0 ) ); // sun irradiance (linear RGB)
		this.uCenter = uniform( new THREE.Vector2( 0.5, 0.5 ) ); // the sun's screen position (uv, y down)
		this.uFade = uniform( 0 );
		this.uProjInv = uniform( new THREE.Matrix4() );
		this.uCamWorld = uniform( new THREE.Matrix4() );
		this.sunRadius = uniform( 0.035 ); // rad (~2°; the real sun is 0.0047: a larger source makes wider shafts)
		this.sunSoft = uniform( 0.02 ); // rad of soft edge outside sunRadius
		this.halo = uniform( 1 ); // the sky around the sun in the mask: halo × cos(angle)^haloPower (the long shafts come from it)
		this.haloPower = uniform( 150 ); // (falls to half at ~5.5°: a wide halo is open sky that washes out the gaps between occluders)
		this.intensity = uniform( 6 ); // (through AgX, 1 was a barely visible glow)
		this.decay = uniform( 1 ); // per-tap weight factor from the pixel toward the sun (< 1: the pixel's surroundings count more)
		this.distance = uniform( 40 ); // m: shafts over a surface at view distance d scale by 1 − exp(−d / distance) (sky: 1)
		this.length = uniform( 1 ); // how far toward the sun each pixel's taps reach (1: all the way)
		this.samples = 64;

		const hw = Math.ceil( width / 2 ), hh = Math.ceil( height / 2 );
		const opts = { type: THREE.HalfFloatType, depthBuffer: false };
		this.maskTarget = new THREE.RenderTarget( hw, hh, opts );
		this.blurTarget = new THREE.RenderTarget( hw, hh, opts );
		this.outTarget = new THREE.RenderTarget( width, height, opts );
		this.output = this.outTarget.texture;

		// mask: sky fraction over the 2 × 2 full-resolution pixels × sun disc
		const sky = ( d ) => reversed ? step( d, 0.0 ) : step( 1.0, d );
		const maskNode = Fn( () => {

			const px = vec2( 1 / width, 1 / height );
			const uv = screenUV;
			let s = float( 0 );
			for ( const [ x, y ] of [ [ - 0.5, - 0.5 ], [ 0.5, - 0.5 ], [ - 0.5, 0.5 ], [ 0.5, 0.5 ] ] ) {

				const t = uv.add( px.mul( vec2( x, y ) ) );
				const open = sky( texture( depthTexture, t ).level( 0 ).x );
				s = s.add( skyAlpha ? open.mul( texture( source, t ).level( 0 ).a ) : open );

			}

			// view ray through the pixel centre (uv y down → NDC y up)
			const ndc = vec4( uv.x.mul( 2 ).sub( 1 ), float( 1 ).sub( uv.y.mul( 2 ) ), 0.5, 1 );
			const v = this.uProjInv.mul( ndc );
			const dirW = normalize( this.uCamWorld.mul( vec4( v.xyz.div( v.w ), 0 ) ).xyz );
			const c = dot( dirW, this.uSunDir );
			// disc by angle: 1 inside sunRadius, smooth to 0 at sunRadius + sunSoft (cos is monotone: compare cosines)
			const disc = smoothstep( this.sunRadius.add( this.sunSoft ).cos(), this.sunRadius.cos(), c );
			const light = max( disc, max( c, 0 ).pow( this.haloPower ).mul( this.halo ) );
			return vec4( s.mul( 0.25 ).mul( light ), 0, 0, 1 );

		} )();
		this.maskQuad = new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: maskNode } ) );

		// radial blur toward the sun (taps outside the screen read 0: no sky known there)
		const maskTex = this.maskTarget.texture;
		const blurNode = Fn( () => {

			const n = this.samples;
			const uv = screenUV;
			const stepUv = this.uCenter.sub( uv ).mul( this.length ).div( n ).toConst();
			const p = uv.add( stepUv.mul( interleavedGradientNoise( screenCoordinate ) ) ).toVar();
			const sum = float( 0 ).toVar();
			const w = float( 1 ).toVar();
			const wsum = float( 0 ).toVar();
			Loop( { start: int( 0 ), end: int( n ), type: 'int', condition: '<' }, () => {

				const inside = step( 0, p.x ).mul( step( p.x, 1 ) ).mul( step( 0, p.y ) ).mul( step( p.y, 1 ) );
				sum.addAssign( texture( maskTex, p ).level( 0 ).x.mul( w ).mul( inside ) );
				wsum.addAssign( w );
				w.mulAssign( this.decay );
				p.addAssign( stepUv );

			} );
			return vec4( sum.div( max( wsum, 1e-6 ) ), 0, 0, 1 );

		} )();
		this.blurQuad = new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: blurNode } ) );

		// composite: source + shafts (sun radiance: irradiance / π per unit of blur, × intensity)
		const blurTex = this.blurTarget.texture;
		const compNode = Fn( () => {

			const base = texture( source, screenUV );
			const r = texture( blurTex, screenUV ).x;
			// in-scattering grows with the length of the view ray: a near wall whose line to the sun crosses sky
			// otherwise turns milky
			const d = texture( depthTexture, screenUV ).level( 0 ).x;
			const v = this.uProjInv.mul( vec4( screenUV.x.mul( 2 ).sub( 1 ), float( 1 ).sub( screenUV.y.mul( 2 ) ), d, 1 ) );
			const dist = v.xyz.div( v.w ).length();
			const haze = sky( d ).max( float( 1 ).sub( dist.div( this.distance ).negate().exp() ) );
			const L = this.uSunE.mul( r.mul( this.intensity ).mul( this.uFade ).mul( haze ).mul( 1 / Math.PI ) );
			return vec4( base.rgb.add( L ), 1 );

		} )();
		this.compQuad = new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: compNode } ) );
		this._v = new THREE.Vector3(); this._f = new THREE.Vector3();

	}

	/** sunDir: unit vector toward the sun (THREE.Vector3); sunIrradiance: linear RGB array */
	setSun( sunDir, sunIrradiance ) {

		this.uSunDir.value.copy( sunDir ).normalize();
		this.uSunE.value.set( ...sunIrradiance );

	}

	/** whether `output` holds this frame (enabled and the sun near the view); else show the source itself */
	get active() {

		return this.enabled && this.uFade.value > 0;

	}

	/**
	 * The passes for this frame (after the source is rendered); `output` holds the result when `active`. Disabled, or
	 * the sun far off the view direction: nothing runs.
	 */
	render( renderer, camera ) {

		if ( ! this.enabled ) return;
		camera.updateMatrixWorld();
		this.uProjInv.value.copy( camera.projectionMatrixInverse );
		this.uCamWorld.value.copy( camera.matrixWorld );
		// the sun's screen position: a point far along its direction from the camera, projected
		const s = this.uSunDir.value;
		const fwd = camera.getWorldDirection( this._f );
		const cosV = fwd.dot( s );
		const v = this._v.copy( camera.position ).addScaledVector( s, 1000 ).project( camera );
		this.uCenter.value.set( v.x * 0.5 + 0.5, 0.5 - v.y * 0.5 );
		// fade: off when the sun is far off the view direction (cos < 0.17, ~80°), and below the horizon
		this.uFade.value = THREE.MathUtils.smoothstep( cosV, 0.17, 0.5 ) * THREE.MathUtils.smoothstep( s.y, - 0.02, 0.04 );
		if ( this.uFade.value <= 0 ) return;
		const prev = renderer.getRenderTarget();
		renderer.setRenderTarget( this.maskTarget ); this.maskQuad.render( renderer );
		renderer.setRenderTarget( this.blurTarget ); this.blurQuad.render( renderer );
		renderer.setRenderTarget( this.outTarget ); this.compQuad.render( renderer );
		renderer.setRenderTarget( prev );

	}

	/** the GPUTexture of `output` (read-backs, e.g. tests/flicker-page.js) */
	outputGPUTexture( renderer ) {

		return renderer.backend.get( this.output ).texture;

	}

	dispose() {

		for ( const t of [ this.maskTarget, this.blurTarget, this.outTarget ] ) t.dispose();
		for ( const q of [ this.maskQuad, this.blurQuad, this.compQuad ] ) q.material.dispose();

	}

}
