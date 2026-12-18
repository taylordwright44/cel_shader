// Cel-shaded open world (8 km walkable, terrain to 24.6 km; world.js, terrain-gen.js): three WebGPU raster only (no path tracing, no networks). Meshlet pipeline (three r187
// MeshletDrawingPipeline: GPU LOD + culling per 64-triangle cluster), toon materials with rim light, a shadow map that
// follows the player, and a post chain: painted sky, depth/normal outlines, blue aerial haze, then the screen-space
// sun shafts (lib/godrays.js), then tone mapping.
//
// URL: pipeline=meshlet|standard (default meshlet)  time=15.5 (hour)  speed=0|1|2 (time stopped / normal: a 24-minute
//      day / fast: 4 minutes; default 1)  godrays=0  outlines=0  seed=7
//      moon=0..1 (the moon's age at the start: 0 new, 0.5 full) lunar= (days in a lunar month, default 8)
//      cover=0..1 (cloud cover, fixed; default: the weather) weather= (seconds into the weather)
//      width= height= (render size; default: the window)  grInt= grHalo= grHaloPow= grDist= (shafts, see godrays.js)
//      pos=x,z yaw= pitch= (start pose; y= height above the ground, flying)  overlay=0 (no click overlay: screenshots)
//      far= (view distance, m; default 24000)  lod= (meshlet LOD threshold, px)  cell= (terrain grid, m: 4 or 8; default 4)
//      grass=full|low|off (default: full; low on touch screens)  wind=0 (no grass sway)  godrays=0 (no sun shafts)  outlines=0|1 (default off on touch screens)  touch=1 (touch controls)  hud=1 (the menu open)  res=0.25..1 (resolution scale; touch screens 0.75)  gputime=0 (no GPU timing)  shadow=4096|2048|1024 (sun shadow map; touch: 2048)  shadowEvery=1|2 (shadow map redrawn every nth frame; touch: 2)  thin= (grass thins past this many m; default 10, low 7)  impostors=0|1 (far trees as impostors; touch: 1)  shadowRange= (m; touch 45, else 70; with csm=0)  csm=0|2|3|4 (cascaded shadows out to csmFar= m; touch 0, else 3)  shadowTaps=1|5 (touch: 1)  bushShadows=0|1 (touch: 0)  canopyGrass= (0–1, less grass under trees; touch 0.65, else 0.45)  treeRing= (with impostors: real trees this many 48 m chunks out; default 3)
//      haze= (aerial haze distance, m; default 2600)  fog=0..3 (off, morning haze, valley mist, thick fog)  ao=0|1|2 (off, on, AO only)
// Keys: WASD move, Shift run (×8 flying), Space jump, C crouch, Z dodge roll, left click punch, right click (held) block, V third / first person, F fly (Space / C up / down), [ ] time of day, T time speed (stopped / normal / fast),
//      R sun shafts, O outlines, G fog preset, K ambient occlusion (off / on / AO only), U clouds, L lens flare, - = view distance,
//      , . LOD threshold, P print pose, I menu, H help
// V switches third / first person (URL cam=1: first); J shows the sun-shaft mask (URL view=1).

import * as THREE from 'three/webgpu';
import { Fn, abs, texture, screenUV, uniform, vec2, vec3, vec4, float, mix, max, min, pow, exp, sin, floor, fract, length, hash, smoothstep, dot, normalize, normalView, mrt, output, neutralToneMapping, saturation, perspectiveDepthToViewZ, color, select, positionView } from 'three/tsl';
import { MeshletDrawingPipeline } from 'three/addons/pipelines/MeshletDrawingPipeline.js';
import { createDevice } from './lib/device.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { GodRays } from './lib/godrays.js';
import { loadCharacter } from './character.js';
import { BASE } from './paths.js';
import { isTouch, setupTouch } from './touch.js';
import { createMenu } from './menu.js';
import { runBenchmark } from './bench.js';
import { createAppearance } from './appearance.js';
import { createCreator, loadLook, BASES } from './creator.js';
import { createHeroLight, HERO_LAYER, HERO_SHADOW_LAYER } from './herolight.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { createWorld, sunDirUniform, sunColorUniform, skyZenithUniform, skyHorizonUniform, SEA, cloudsOn, cloudCover, leafLight, cloudField, CLOUD_ALT, CLOUD_EDGE } from './world.js';

const q = new URLSearchParams( location.search );
const num = ( k, d ) => ( q.has( k ) ? Number( q.get( k ) ) : d );
const hud = document.getElementById( 'hud' ), help = document.getElementById( 'help' ), start = document.getElementById( 'start' );
// the render size: the window's, in device pixels, scaled down to fit 1920 × 1080 keeping the window's shape
const touch = isTouch();
// (touch: always landscape — the game asks for it, and covers a portrait screen with "turn your phone")
const vw = touch ? Math.max( innerWidth, innerHeight ) : innerWidth, vh = touch ? Math.min( innerWidth, innerHeight ) : innerHeight;
// (res=: a fraction of that, e.g. 0.5; the menu's Resolution)
const dpr = devicePixelRatio, fit = Math.min( 1, 1920 / ( vw * dpr ), 1080 / ( vh * dpr ) ) * THREE.MathUtils.clamp( num( 'res', touch ? 0.75 : 1 ), 0.25, 1 ); // (touch screens: 75 %)
const cfg = {
	width: num( 'width', Math.round( vw * dpr * fit / 2 ) * 2 ),
	height: num( 'height', Math.round( vh * dpr * fit / 2 ) * 2 ),
	pipeline: q.get( 'pipeline' ) ?? 'meshlet',
	time: num( 'time', 15.5 ), // (the afternoon: ~2 minutes of sun before it sets behind the hills at the spawn, ~17:15)
	seed: num( 'seed', 7 ),
	far: num( 'far', 24000 ),
	cell: num( 'cell', 4 ),
	grass: q.get( 'grass' ) ?? ( touch ? 'low' : 'full' ), // full, low (phones) or off: world.js
	wind: q.get( 'wind' ) !== '0', // grass and flowers swaying
	impostors: ( q.get( 'impostors' ) ?? ( touch ? '1' : '0' ) ) === '1' // far trees as impostors (forest.js): touch screens
};
help.textContent = [ 'click: capture mouse', 'WASD move · Shift run · Space jump · F fly', 'C crouch (hold) · Z dodge roll · left click punch · right click block (hold) · swim in deep water', '[ ] time of day · T (or click the clock) time: stopped / normal / fast · M N next / previous day (moon phase)', 'V third / first person · R sun shafts · O outlines · J shaft mask', 'G fog · K ambient occlusion · U clouds · L lens flare', '- = view distance · , . LOD threshold', 'B character creator · P print pose · I menu · H hide help' ].join( '\n' );

// light from a body near the horizon: fades smoothly as it sinks, from ~13° up to none at all just above the
// horizon (elevation sine 0.02), and returns the same way as it rises. Nothing lights the world from at or below the
// ground plane (grazing light slipped past the hills and lit faces from beneath); between sunset and moonrise only
// the sky light (hemisphere) remains
const horizonFade = ( y ) => THREE.MathUtils.smoothstep( y, 0.02, 0.22 );

// 0 … 1 … 0: the sun low but up (from ~30°, full under ~12°, gone at the horizon) — early enough that the golden
// light still reaches the land before the sun drops behind the ranges
const goldenOf = ( y ) => ( 1 - THREE.MathUtils.smoothstep( y, 0.2, 0.5 ) ) * THREE.MathUtils.smoothstep( y, - 0.02, 0.08 );

// sun path: rises in the east at 6, sets in the west at 19, never overhead
function sunAt( h ) {

	const t = ( h - 6 ) / 13; // 0 … 1 over the day
	const el = Math.sin( Math.PI * THREE.MathUtils.clamp( t, 0, 1 ) ) * 0.95 - 0.06;
	const az = Math.PI * t;
	const dir = new THREE.Vector3( Math.cos( az ) * Math.cos( el ), Math.sin( el ), - 0.45 * Math.cos( el ) ).normalize();
	const low = THREE.MathUtils.smoothstep( dir.y, - 0.05, 0.35 ); // low sun: warmer, dimmer
	const col = new THREE.Color( 1, 0.62 + 0.33 * low, 0.38 + 0.5 * low );
	// golden hour: while the sun is up but low (under ~30°, ~16:30 on), its light deepens to gold
	const golden = goldenOf( dir.y );
	col.lerp( new THREE.Color( 1, 0.7, 0.36 ), golden * 0.75 );
	return { dir, col, strength: 3.4 * horizonFade( dir.y ) * ( 1 + 0.12 * golden ), golden };

}

// the moon's phases: its age goes 0 (new) → 0.25 (first quarter) → 0.5 (full) → 0.75 (last quarter) → 1 over a
// lunar month of LUNAR game days (lunar= in the URL; 29.5 is the real one). How much of the disc is lit is
// (1 − cos 2π age) / 2; its light (key light, shafts, glow, cloud rims) is that to the power 1.5 — a half moon gives
// a third of the full moon's light (the real one, nearer a tenth, leaves the night black), a new moon none
const LUNAR = num( 'lunar', 8 );
const moonLitFraction = ( age ) => ( 1 - Math.cos( 2 * Math.PI * age ) ) / 2;
const moonLight = ( age ) => Math.pow( moonLitFraction( age ), 1.5 );
const PHASES = [ 'new moon', 'waxing crescent', 'first quarter', 'waxing gibbous', 'full moon', 'waning gibbous', 'last quarter', 'waning crescent' ];
const phaseName = ( age ) => PHASES[ Math.round( age * 8 ) % 8 ];

// moon path: on a lower arc than the sun's, tilted the other way. It rises ~50 min later each day, as the real one
// does: the full moon rises at sunset (~18:20) and sets at dawn, the new moon rises and sets with the sun (unseen in
// its glare), a waxing crescent hangs in the west after sunset, the last quarter rises around midnight
function moonAt( h, age = 0.5 ) {

	const rise = 18.3 + ( age - 0.5 ) * 24;
	const t = ( ( ( h - rise ) % 24 + 48 ) % 24 ) / 12.75;
	const el = Math.sin( Math.PI * THREE.MathUtils.clamp( t, 0, 1 ) ) * 0.8 - 0.06;
	const az = Math.PI * THREE.MathUtils.clamp( t, 0, 1 );
	const dir = new THREE.Vector3( Math.cos( az ) * Math.cos( el ), Math.sin( el ), 0.35 * Math.cos( el ) ).normalize();
	return { dir, col: new THREE.Color( 0.6, 0.7, 1.0 ), strength: 0.6 * horizonFade( dir.y ) * moonLight( age ) };

}

async function main() {

	if ( ! navigator.gpu ) {

		start.textContent = 'This needs WebGPU: Chrome or Edge on a computer, Chrome on Android, or Safari on iOS 26 or newer.';
		hud.textContent = '';
		return;

	}
	const { device } = await createDevice();
	// (trackTimestamp: the GPU's own time per frame for the readout, where the device has timestamp queries)
	const renderer = new THREE.WebGPURenderer( { device, antialias: false, trackTimestamp: q.get( 'gputime' ) !== '0' } );
	renderer.setPixelRatio( 1 );
	renderer.setSize( cfg.width, cfg.height, false );
	renderer.toneMapping = THREE.NoToneMapping;
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = THREE.PCFShadowMap; // (PCFSoft: removed from WebGPU, PCF used anyway)
	const pipeline = cfg.pipeline === 'meshlet' ? new MeshletDrawingPipeline( { lodThreshold: num( 'lod', 1 ), minScreenRadius: 1.2 } ) : new THREE.StandardDrawingPipeline();
	renderer.drawingPipeline = pipeline;
	document.body.prepend( renderer.domElement );
	await renderer.init();

	// the loading screen: what's happening and a bar (f: 0 … 1 of the whole load; null keeps the bar where it is)
	let loadBar = null, loadText = null;
	const loading = ( text, f = null ) => {

		if ( ! loadBar || ! start.contains( loadBar ) ) {

			start.innerHTML = '<div class="loading"><div class="what"></div><div class="bar"><i></i></div><div class="seed"></div></div>';
			loadBar = start.querySelector( '.bar i' ); loadText = start.querySelector( '.what' );
			start.querySelector( '.seed' ).textContent = 'world seed ' + cfg.seed;

		}

		loadText.textContent = text;
		if ( f != null ) loadBar.style.width = ( Math.max( 0, Math.min( 1, f ) ) * 100 ).toFixed( 1 ) + '%';

	};
	loading( 'generating the world', 0 );
	await new Promise( ( r ) => setTimeout( r, 0 ) );
	const t0 = performance.now();
	const world = await createWorld( { seed: cfg.seed, cell: cfg.cell, grassLevel: cfg.grass, grassWind: cfg.wind, grassThin: q.has( 'thin' ) ? num( 'thin', 10 ) : null, treeRing: num( 'treeRing', 3 ), impostors: cfg.impostors, bushShadows: ( q.get( 'bushShadows' ) ?? ( touch ? '0' : '1' ) ) === '1', canopyGrass: num( 'canopyGrass', touch ? 0.65 : 0.45 ), viewHeight: cfg.height, pipeline, renderer, onProgress: ( t, f ) => loading( t, f == null ? null : f * 0.85 ) } );
	const buildMs = performance.now() - t0;
	const { scene, sun } = world;
	// the sun's shadow map: 4096² over 140 m (3.4 cm texels); touch screens 2048² (6.8 cm), shadow= to choose
	const shadowSize = THREE.MathUtils.clamp( num( 'shadow', touch ? 2048 : 4096 ), 512, 8192 );
	sun.shadow.mapSize.set( shadowSize, shadowSize );
	// touch screens: the shadow map over 90 m, not 140 (fewer trees drawn into it, sharper), and one look-up of it
	// per pixel (the hardware's 2 × 2 filter), not five — every leaf layer, blade and ground pixel looks it up;
	// the shadows fade out towards the map's edge. shadowRange= (m, half-width), shadowTaps=1|5
	const shadowRange = THREE.MathUtils.clamp( num( 'shadowRange', touch ? 45 : 70 ), 20, 150 );
	Object.assign( sun.shadow.camera, { left: - shadowRange, right: shadowRange, top: shadowRange, bottom: - shadowRange } );
	sun.shadow.camera.updateProjectionMatrix();
	if ( num( 'shadowTaps', touch ? 1 : 5 ) === 1 ) sun.shadow.filterNode = Fn( ( { depthTexture, shadowCoord } ) => {

		const lit = texture( depthTexture, shadowCoord.xy ).compare( shadowCoord.z );
		const edge = min( min( shadowCoord.x, float( 1 ).sub( shadowCoord.x ) ), min( shadowCoord.y, float( 1 ).sub( shadowCoord.y ) ) );
		return mix( float( 1 ), lit, smoothstep( 0, 0.1, edge ) );

	} );
	// the shadow map redrawn every frame, or (touch screens) every 2nd: the biggest fixed cost of a frame on a phone
	// (the light moves only on the frames it's redrawn, so the shadows never slide over a stale map); shadowEvery=
	let shadowEvery = THREE.MathUtils.clamp( Math.round( num( 'shadowEvery', touch ? 2 : 1 ) ), 1, 4 );
	sun.shadow.autoUpdate = false;
	// cascaded shadows (csm=2|3|4; 0: the one map above): a sharp map near the eye and coarser ones further out, each
	// fitted to its slice of the view, out to csmFar m (default 300; the one map: 70). csmSplits= the slices' ends (m),
	// csmSize= each map's size (default: shadow= for the nearest, half that for the rest). On by default (3) on
	// computers: +0.7–1.0 ms GPU at 1080p on an RTX 2080 Ti (meadow / dense forest), for tree shadows out to 300 m and
	// sharper ones nearby. Touch screens: the one map (not measured on a phone yet)
	const csmN = THREE.MathUtils.clamp( Math.round( num( 'csm', touch ? 0 : 3 ) ), 0, 4 );
	let csm = null;
	if ( csmN > 0 ) {

		const far = num( 'csmFar', 300 );
		const ends = ( q.get( 'csmSplits' ) ?? ( csmN === 2 ? '40' : csmN === 3 ? '25,90' : '15,45,120' ) ).split( ',' ).map( Number );
		const sizes = ( q.get( 'csmSize' ) ?? [ shadowSize, ...Array( csmN - 1 ).fill( shadowSize / 2 ) ].join( ',' ) ).split( ',' ).map( Number );
		csm = new CSMShadowNode( sun, { cascades: csmN, maxFar: far, mode: 'custom', lightMargin: 250,
			customSplitsCallback: ( n, near, f, out ) => { for ( let i = 0; i < n - 1; i ++ ) out.push( ends[ i ] / f ); out.push( 1 ); } } );
		csm.fade = true; // (cascades blend into each other)
		// each cascade's map: its own size, and deep enough for the margin behind it plus its slice
		const init = csm._init.bind( csm );
		csm._init = ( builder ) => {

			init( builder );
			csm.lights.forEach( ( l, i ) => { l.shadow.mapSize.set( sizes[ i ] ?? sizes.at( - 1 ), sizes[ i ] ?? sizes.at( - 1 ) ); l.shadow.camera.near = 1; l.shadow.camera.far = 250 + 2 * far; l.shadow.camera.updateProjectionMatrix(); } );

		};
		// past the last cascade: fade to unshadowed over its last 15 % (as the one map fades at its edge), not a line
		const setup = csm.setup.bind( csm );
		csm.setup = ( builder ) => mix( setup( builder ), vec4( 1 ), smoothstep( far * 0.85, far, positionView.z.negate() ) );
		sun.shadow.shadowNode = csm;

	}
	let shadowN = 0;
	// the player's character (character.js); without it (failed to load), first person only
	loading( 'loading the character', 0.9 );
	const here = BASE;
	// her own key light (herolight.js): the sun copied, with a small sharp shadow map of the world only; she casts
	// into the sun's map from her own layers. heroLight=0: the scene's sun on her as on the rest (and its coarse
	// shadow map, looked up half a metre toward the light: character.js)
	let fill = null;
	scene.traverse( ( o ) => { if ( o.isHemisphereLight ) fill = o; } );
	const heroLight = q.get( 'heroLight' ) === '0' ? null : createHeroLight( { sun, fill } );
	if ( heroLight ) { sun.shadow.camera.layers.enable( HERO_LAYER ); sun.shadow.camera.layers.enable( HERO_SHADOW_LAYER ); }
	const heroLights = heroLight ? { lightsNode: heroLight.node } : {};
	// any VRM (0.x or 1.0) can be the character: URL avatar=<name> loads models/<name>.vrm; dropping a .vrm file on
	// the page swaps it in live. Without it, the creator's body (BASES: the girl or the boy, with its hair part)
	const avatar = /^[\w.-]+$/.test( q.get( 'avatar' ) ?? '' ) ? q.get( 'avatar' ) : null;
	const toon = q.get( 'toon' ) !== '0'; // (toon=0: the character's shading as made — toonshade.js off)
	const baseModel = ( name ) => {

		const b = BASES[ name ] ?? BASES.girl;
		return [ here + 'models/' + b.file + '.vrm', { hair: b.hair ? here + 'models/' + b.hair + '.vrm' : null, chest: b.chest ?? true } ];

	};
	const [ heroUrl, heroOpts ] = avatar ? [ here + 'models/' + avatar + '.vrm', {} ] : baseModel( loadLook().base );
	let hero = await loadCharacter( heroUrl, renderer, { light: sun, toon, ...heroLights, ...heroOpts } ).catch( ( e ) => { console.warn( 'character:', e ); return null; } );
	if ( hero ) scene.add( hero.object );
	// her look (appearance.js), changed in the character creator (creator.js, B), kept in the browser
	const creatorOpts = {
		onClose: () => document.body.classList.remove( 'creating' ),
		onBase: avatar ? null : ( name ) => setCharacter( ...baseModel( name ) )
	};
	let creator = hero ? createCreator( { appearance: createAppearance( hero ), ...creatorOpts } ) : null;

	const camera = new THREE.PerspectiveCamera( 68, cfg.width / cfg.height, 0.5, cfg.far );
	camera.rotation.order = 'YXZ';
	if ( heroLight ) camera.layers.enable( HERO_LAYER ); // (her layer: herolight.js)

	// ---------------------------------------------------------------- render targets and post
	const W = cfg.width, H = cfg.height;
	const sceneRT = new THREE.RenderTarget( W, H, { count: 2, type: THREE.HalfFloatType, depthBuffer: true, samples: num( 'msaa', 4 ) } );
	sceneRT.textures[ 0 ].name = 'output';
	sceneRT.textures[ 1 ].name = 'normal';
	sceneRT.depthTexture = new THREE.DepthTexture( W, H, THREE.FloatType );
	// normal.w = 1: no outline (grass tufts set it through their mrtNode)
	const sceneMRT = mrt( { output, normal: vec4( normalView, 0 ), } );
	scene.traverse( ( o ) => { if ( o.isInstancedMesh && o.castShadow === false && o.material.positionNode ) o.material.mrtNode = mrt( { normal: vec4( normalView, 1 ) } ); } );

	const gradedRT = new THREE.RenderTarget( W, H, { type: THREE.HalfFloatType, depthBuffer: false } );

	const uProjInv = uniform( new THREE.Matrix4() ), uCamWorld = uniform( new THREE.Matrix4() ), uCamFwd = uniform( new THREE.Vector3() );
	const uNear = uniform( camera.near ), uFar = uniform( camera.far );
	// the sky's sun and moon; sunDirUniform / sunColorUniform (world.js) are the key light, sun or moon, past the hills
	const uSunDir = uniform( new THREE.Vector3( 0, 1, 0 ) ), uSunCol = uniform( new THREE.Color() );
	const uMoonDir = uniform( new THREE.Vector3( 0, - 1, 0 ) ), uNight = uniform( 0 );
	const uMoonAge = uniform( 0.5 ), uMoonLit = uniform( 1 ); // (age 0 new … 0.5 full; its light 0 … 1)
	const uHaze = uniform( num( 'haze', 2600 ) );
	// height fog: density ρ(y) = density · exp( −( y − base ) / falloff ), integrated exactly along each view ray
	const FOGS = [
		{ name: 'off', density: 0, base: 0, falloff: 1 },
		{ name: 'morning haze', density: 0.0012, base: 40, falloff: 90 },
		{ name: 'valley mist', density: 0.0035, base: 12, falloff: 12 },
		{ name: 'thick fog', density: 0.014, base: 60, falloff: 400 }
	];
	let fogIndex = THREE.MathUtils.clamp( num( 'fog', 0 ), 0, FOGS.length - 1 );
	const uFogDensity = uniform( 0 ), uFogBase = uniform( 0 ), uFogFalloff = uniform( 1 ), uCamPos = uniform( new THREE.Vector3() );
	const applyFog = () => { const f = FOGS[ fogIndex ]; uFogDensity.value = f.density; uFogBase.value = f.base; uFogFalloff.value = f.falloff; };
	applyFog();
	const fogTau = ( o, dir, L ) => { // optical depth from o along dir (unit) over L metres

		const a = uFogDensity.mul( exp( o.y.sub( uFogBase ).div( uFogFalloff ).negate().clamp( - 40, 40 ) ) );
		const k = dir.y.div( uFogFalloff );
		const slant = float( 1 ).sub( exp( k.mul( L ).negate().clamp( - 40, 40 ) ) ).div( k );
		return a.mul( select( abs( k ).lessThan( 1e-5 ), L, slant ) );

	};
	const uOutlines = uniform( ( q.get( 'outlines' ) ?? ( touch ? '0' : '1' ) ) === '0' ? 0 : 1 ); // (off by default on touch screens: at their lower resolution the lines turn jagged first)
	const uSkyDay = uniform( 1 ); // 0 at night
	const uGolden = uniform( 0 ); // golden hour (sunAt)

	const colorTex = sceneRT.textures[ 0 ], normalTex = sceneRT.textures[ 1 ], depthTex = sceneRT.depthTexture;
	const viewDir = ( uv ) => {

		const v = uProjInv.mul( vec4( uv.x.mul( 2 ).sub( 1 ), float( 1 ).sub( uv.y.mul( 2 ) ), 0.5, 1 ) );
		return normalize( uCamWorld.mul( vec4( v.xyz.div( v.w ), 0 ) ).xyz );

	};

	// painted sky: zenith blue to a pale horizon, a warm glow around the sun
	const skyColor = Fn( ( [ dir ] ) => {

		const up = max( dir.y, 0 );
		const zen = mix( color( 0x0b1730 ), color( 0x3f86d6 ), uSkyDay ), hor = mix( color( 0x1c2a44 ), color( 0xcfe6f2 ), uSkyDay );
		let c = mix( hor, zen, pow( up, 0.55 ) );
		const s = max( dot( dir, uSunDir ), 0 );
		c = c.add( uSunCol.mul( pow( s, 8 ).mul( 0.22 ).add( pow( s, 64 ).mul( 0.35 ) ) ).mul( uSkyDay ) );
		// golden hour: the low sky warms to orange-gold, most on the sun's side
		const side = max( dot( normalize( vec3( dir.x, 0, dir.z ).add( vec3( 0, 1e-4, 0 ) ) ), normalize( vec3( uSunDir.x, 0, uSunDir.z ).add( vec3( 0, 1e-4, 0 ) ) ) ), 0 );
		c = mix( c, c.mul( vec3( 1.3, 0.92, 0.66 ) ).add( vec3( 0.14, 0.05, 0 ) ), uGolden.mul( pow( float( 1 ).sub( up ), 2.5 ) ).mul( side.mul( 0.6 ).add( 0.4 ) ).mul( 0.85 ) );
		const m = max( dot( dir, uMoonDir ), 0 );
		c = c.add( color( 0x8ea4d6 ).mul( pow( m, 24 ).mul( 0.22 ).add( pow( m, 400 ).mul( 0.5 ) ) ).mul( uNight ).mul( uMoonLit ) );
		return c;

	} );

	// ambient occlusion: GTAO (three addon) on the scene's depth and view normals, half resolution, then the edge-aware
	// denoiser. Screen space and after lighting: it darkens the colour, not only the sky light (that would need the
	// occlusion before the scene pass, i.e. a second geometry pass)
	const aoPass = ao( texture( sceneRT.depthTexture ), texture( sceneRT.textures[ 1 ] ), camera );
	aoPass.resolutionScale = 0.5;
	aoPass.radius.value = num( 'aoRadius', 3 ); // m: trunk bases, under crowns, rocks in grass
	aoPass.thickness.value = 2;
	aoPass.scale.value = num( 'aoScale', 1.4 );
	const aoDenoised = denoise( aoPass.getTextureNode(), texture( sceneRT.depthTexture ), texture( sceneRT.textures[ 1 ] ), camera );
	let aoMode = THREE.MathUtils.clamp( num( 'ao', touch ? 0 : 1 ), 0, 2 ); // (off by default on touch screens)
	const uAOStrength = uniform( 0.85 );

	const gradeNode = ( aoMode_ ) => Fn( () => {

		const uv = screenUV;
		const px = vec2( 1 / W, 1 / H );
		const d = texture( depthTex, uv ).level( 0 ).x;
		const dir = viewDir( uv );
		const isSky = d.greaterThanEqual( 1 );
		// the moon: a disc with soft grey maria; stars: one per lucky cell of a 3D grid on the view direction, twinkling
		const md = dot( dir, uMoonDir );
		const mo = dir.sub( uMoonDir ).mul( 30 ); // ~ ±1 across the disc
		const maria = sin( mo.x.mul( 4.1 ).add( 1 ) ).mul( sin( mo.y.mul( 3.3 ).add( mo.z.mul( 2.7 ) ) ) ).mul( sin( mo.z.mul( 5.3 ).sub( mo.y ) ) );
		// the phase: the disc as a sphere facing us, lit from L — behind it at new moon, beside it at the quarters,
		// from our side at full; waxing lit on the right. A crisp (toon) terminator; the dark side keeps a faint
		// earthshine and hides the stars behind it
		const disc = smoothstep( 0.99935, 0.9995, md );
		const mRight = normalize( vec3( uMoonDir.z.negate(), 0, uMoonDir.x ).add( vec3( 1e-5, 0, 0 ) ) ), mUp = mRight.cross( uMoonDir ).negate();
		const muv = vec2( dot( dir.sub( uMoonDir ), mRight ), dot( dir.sub( uMoonDir ), mUp ) ).div( 0.034 );
		const mn = vec3( muv, float( 1 ).sub( dot( muv, muv ) ).max( 0 ).sqrt() );
		const ph = uMoonAge.mul( Math.PI * 2 );
		const litSide = smoothstep( - 0.04, 0.04, dot( mn, vec3( ph.sin(), 0, ph.cos().negate() ) ) );
		const moonFace = vec3( 1.0, 0.97, 0.9 ).mul( smoothstep( - 0.25, 0.4, maria ).mul( - 0.3 ).add( 1 ) );
		const moon = moonFace.mul( litSide.mul( 1.3 ).add( 0.025 ) ).mul( disc );
		const sc = dir.mul( 150 ), cell = floor( sc ).add( 512 );
		const hs = hash( cell.x.add( cell.y.mul( 1031 ) ).add( cell.z.mul( 1031 * 1031 ) ) );
		const h2 = hash( cell.x.mul( 7 ).add( cell.y.mul( 3001 ) ).add( cell.z.mul( 977 ) ) );
		const star = smoothstep( 0.3, 0.08, length( fract( sc ).sub( 0.5 ) ) ).mul( smoothstep( 0.988, 0.996, hs ) )
			.mul( sin( world.time.mul( 2.3 ).add( h2.mul( 60 ) ) ).mul( 0.3 ).add( 0.7 ) ).mul( h2.mul( 1.6 ).add( 0.4 ) );
		// (stars a little brighter on dark-moon nights)
		const night = vec3( 0.9, 0.95, 1.1 ).mul( star ).mul( smoothstep( 0.03, 0.25, dir.y ) ).mul( float( 1 ).sub( disc ) ).mul( mix( 1.35, 0.85, uMoonLit ) ).add( moon ).mul( uNight );
		let sky = skyColor( dir ).add( uSunCol.mul( 9 ).mul( smoothstep( 0.99955, 0.9997, dot( dir, uSunDir ) ) ).mul( uSkyDay ) ).add( night );
		// by day, a pale moon: its lit side only, washed into the blue
		sky = mix( sky, vec3( 0.93, 0.95, 1.0 ), disc.mul( litSide ).mul( float( 1 ).sub( uNight ) ).mul( 0.4 ).mul( smoothstep( 0.0, 0.08, uMoonDir.y ) ) );

		// clouds (world.js cloudField): where the view ray meets the layer. Painted: a crisp edge, two toon tones —
		// lit, or shaded where the cloud is thicker toward the sun (the field sampled 160 m that way) — a bright
		// rim against the sun, warm at sunset, dark blue at night with a moonlit edge; far ones fade into the haze
		const ct = float( CLOUD_ALT ).sub( uCamPos.y ).div( max( dir.y, 0.004 ) );
		const hit = uCamPos.xz.add( dir.xz.mul( ct ) );
		const detail = smoothstep( 14000, 5000, ct );
		const cn = cloudField( hit, detail );
		const toSun = normalize( uSunDir.xz.add( vec2( 1e-4, 0 ) ) );
		const thick = smoothstep( 0.3, 0.36, cloudField( hit.add( toSun.mul( 160 ) ), detail ) );
		const calpha = smoothstep( CLOUD_EDGE[ 0 ], CLOUD_EDGE[ 1 ], cn ).mul( smoothstep( 0.0, 0.06, dir.y ) ).mul( cloudsOn );
		const sunset = float( 1 ).sub( smoothstep( 0.05, 0.4, uSunDir.y ) );
		const lit = mix( vec3( 1.0, 0.99, 0.97 ), uSunCol.mul( vec3( 1.05, 0.95, 0.9 ) ), sunset.mul( 0.7 ) );
		const shade = mix( vec3( 0.66, 0.73, 0.86 ), vec3( 0.62, 0.5, 0.58 ), sunset.mul( 0.8 ) );
		let cc = mix( lit, shade, thick.mul( 0.85 ) );
		const rim = smoothstep( CLOUD_EDGE[ 0 ], CLOUD_EDGE[ 0 ] + 0.025, cn ).mul( smoothstep( CLOUD_EDGE[ 1 ] + 0.04, CLOUD_EDGE[ 0 ] + 0.025, cn ) );
		cc = cc.add( uSunCol.mul( rim.mul( pow( max( dot( dir, uSunDir ), 0 ), 6 ) ).mul( 0.9 ) ) );
		const nightC = vec3( 0.05, 0.065, 0.1 ).add( vec3( 0.25, 0.3, 0.42 ).mul( rim.mul( 0.5 ).add( 0.15 ) ).mul( pow( max( dot( dir, uMoonDir ), 0 ), 3 ) ).mul( uMoonLit ) );
		cc = mix( nightC, cc, smoothstep( - 0.03, 0.1, uSunDir.y ) ); // (not uSkyDay: it never quite reaches 0 at night)
		const cloudHaze = smoothstep( 3000, 26000, ct ).mul( 0.85 );
		cc = mix( cc, skyColor( normalize( vec3( dir.x, max( dir.y, 0.02 ).mul( 0.3 ), dir.z ) ) ), cloudHaze );
		sky = mix( sky, cc, calpha );

		// outlines: a pixel nearer than a neighbour by > 6 % of its depth (silhouette) or with a normal turning > ~40°
		const z = perspectiveDepthToViewZ( d, uNear, uFar ).negate();
		const nc = texture( normalTex, uv ).level( 0 );
		const edge = float( 0 ).toVar();
		for ( const [ ox, oy ] of [ [ 1, 0 ], [ - 1, 0 ], [ 0, 1 ], [ 0, - 1 ] ] ) {

			const o = uv.add( px.mul( vec2( ox, oy ) ) );
			const dn = texture( depthTex, o ).level( 0 ).x;
			const zn = perspectiveDepthToViewZ( dn, uNear, uFar ).negate();
			const nn = texture( normalTex, o ).level( 0 );
			const sil = smoothstep( 0.04, 0.09, zn.sub( z ).div( z ) );
			const crease = smoothstep( 0.82, 0.6, dot( nc.xyz, nn.xyz ) ).mul( float( 1 ).sub( nn.w ) );
			edge.assign( max( edge, max( sil, crease ) ) );

		}

		const noLine = nc.w; // grass
		const fade = float( 1 ).sub( smoothstep( 25, 110, z ) );
		const line = edge.mul( float( 1 ).sub( noLine ) ).mul( fade ).mul( uOutlines );
		let c = texture( colorTex, uv ).level( 0 ).rgb;
		c = mix( c, c.mul( 0.28 ).add( vec3( 0.01, 0.012, 0.02 ) ), line.mul( 0.85 ) );
		if ( aoMode_ > 0 ) {

			const occ = mix( float( 1 ), aoDenoised.r, uAOStrength.mul( float( 1 ).sub( smoothstep( 60, 180, z ) ) ) );
			if ( aoMode_ === 2 ) return vec4( vec3( select( isSky, float( 1 ), occ ) ), 1 );
			c = c.mul( occ );

		}

		// aerial haze: distant land fades to the horizon blue (the layered look of far ranges); thinner with altitude
		const hz = max( z.sub( 40 ), 0 ).div( uHaze ).mul( exp( max( dir.y.mul( z ), 0 ).div( - 900 ) ).mul( 0.6 ).add( 0.4 ) );
		const haze = float( 1 ).sub( exp( hz.negate() ) );
		const hazeCol = skyColor( normalize( vec3( dir.x, max( dir.y, 0.02 ).mul( 0.3 ), dir.z ) ) ).mul( 0.95 );
		c = mix( c, hazeCol, min( haze, 0.97 ) );
		let out = select( isSky, sky, c );

		// height fog over everything (the sky too: 30 km of it toward the horizon); lit toward the sun / moon
		const L = select( isSky, float( 30000 ), z.div( max( dot( dir, uCamFwd ), 0.05 ) ) );
		const fog = float( 1 ).sub( exp( fogTau( uCamPos, dir, L ).negate() ) );
		const toward = pow( max( dot( dir, uSunDir ), 0 ), 6 ).mul( uSkyDay ).mul( 0.8 );
		const fogCol = hazeCol.mul( 1.02 ).add( uSunCol.mul( toward ) ).add( color( 0x8ea4d6 ).mul( pow( max( dot( dir, uMoonDir ), 0 ), 8 ).mul( 0.15 ).mul( uNight ).mul( uMoonLit ) ) );
		out = mix( out, fogCol, fog );
		// alpha: how open the sky is here (the sun shafts' mask and the flare use it)
		return vec4( out, select( isSky, float( 1 ).sub( calpha ), float( 1 ) ) );

	} )();
	// (NoBlending: an opaque material's alpha is forced to 1 — this one carries how open the sky is)
	const gradeQuads = [ 0, 1, 2 ].map( ( m ) => new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: gradeNode( m ), blending: THREE.NoBlending } ) ) );

	const godrays = new GodRays( { depthTexture: depthTex, source: gradedRT.texture, width: W, height: H, skyAlpha: true } );
	godrays.enabled = q.get( 'godrays' ) !== '0';
	godrays.distance.value = 70;
	godrays.intensity.value = 2.5;
	godrays.halo.value = 0.55; // (the halo's blur is what whitened the view toward the sun)
	godrays.setSun( new THREE.Vector3( 0, 1, 0 ), [ 0, 0, 0 ] );
	for ( const [ k, u ] of [ [ 'grInt', 'intensity' ], [ 'grHalo', 'halo' ], [ 'grHaloPow', 'haloPower' ], [ 'grDecay', 'decay' ], [ 'grRadius', 'sunRadius' ], [ 'grDist', 'distance' ] ] ) if ( q.has( k ) ) godrays[ u ].value = Number( q.get( k ) );
	let view = num( 'view', 0 ); // 1: the sun-shaft mask

	const exposure = uniform( 1 );
	// looking into the sun: glare — the exposure dips (an eye squinting) as the visible sun nears the middle of the view
	// (uGlare, eased on the CPU from the terrain test: no flicker as leaves cross the disc) — and a lens flare: ghosts
	// along the line from the sun through the middle of the frame, a thin halo ring and a horizontal streak, added
	// after tone mapping, scaled by how much of the sun's disc the depth buffer shows as sky (12 taps)
	const uSunUV = uniform( new THREE.Vector2( - 9, - 9 ) ), uFlare = uniform( 0 ), uGlare = uniform( 0 );
	let flareOn = num( 'flare', 1 ) > 0;
	const ASPECT = vec2( W / H, 1 );
	const flare = Fn( () => {

		let seen = float( 0 ), open = float( 0 );
		for ( let i = 0; i < 12; i ++ ) {

			const a = i / 12 * Math.PI * 2, r = i % 2 ? 0.006 : 0.012;
			const t = uSunUV.add( vec2( Math.cos( a ) * r, Math.sin( a ) * r ).div( ASPECT ) );
			const inside = t.x.greaterThan( 0 ).and( t.x.lessThan( 1 ) ).and( t.y.greaterThan( 0 ) ).and( t.y.lessThan( 1 ) );
			const sa = texture( gradedRT.texture, t ).level( 0 ).a;
			seen = seen.add( select( inside.and( texture( depthTex, t ).level( 0 ).x.greaterThanEqual( 1 ) ), sa.div( 12 ), float( 0 ) ) );
			open = open.add( select( inside, sa, float( 1 ) ).div( 12 ) );

		}

		const p = screenUV.sub( 0.5 ).mul( ASPECT ), sp = uSunUV.sub( 0.5 ).mul( ASPECT );
		let f = vec3( 0 );
		for ( const [ k, r, col, a ] of [ [ 0.32, 0.03, [ 1, 0.8, 0.5 ], 0.13 ], [ - 0.22, 0.045, [ 1, 0.7, 0.35 ], 0.18 ], [ - 0.48, 0.075, [ 0.45, 0.85, 0.5 ], 0.09 ],
			[ - 0.8, 0.13, [ 0.4, 0.6, 1 ], 0.06 ], [ - 1.15, 0.04, [ 1, 0.5, 0.45 ], 0.22 ], [ - 1.55, 0.2, [ 0.55, 0.7, 1 ], 0.045 ] ] ) {

			const d = length( p.sub( sp.mul( k ) ) );
			// a soft disc with a brighter rim
			const disc = smoothstep( r, r * 0.75, d ).mul( 0.6 ).add( smoothstep( r * 0.7, r * 0.95, d ).mul( smoothstep( r * 1.05, r * 0.95, d ) ).mul( 0.5 ) );
			f = f.add( vec3( ...col ).mul( disc.mul( a ) ) );

		}

		const ds = p.sub( sp ), dl = length( ds );
		for ( const [ ch, off ] of [ [ vec3( 1, 0.3, 0.2 ), 0.0 ], [ vec3( 0.3, 1, 0.3 ), 0.008 ], [ vec3( 0.25, 0.35, 1 ), 0.016 ] ] ) f = f.add( ch.mul( exp( pow( dl.sub( 0.3 + off ).div( 0.01 ), 2 ).negate() ).mul( 0.035 ) ) );
		f = f.add( vec3( 0.75, 0.85, 1 ).mul( exp( abs( ds.y ).mul( - 180 ) ).mul( exp( abs( ds.x ).mul( - 3 ) ) ).mul( 0.22 ) ) );
		f = f.add( vec3( 1, 0.9, 0.75 ).mul( exp( dl.mul( - 14 ) ).mul( 0.18 ) ) ); // the glow on the lens around the sun
		return vec4( f.mul( seen ).mul( uFlare ), open );

	} );
	const display = ( src ) => new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: Fn( () =>
	{

		const fl = flare(); // (rgb: the flare; a: how open the sky is over the sun — a cloud over it, no glare)
		const graded = saturation( neutralToneMapping( texture( src, screenUV ).rgb, exposure.mul( float( 1 ).sub( uGlare.mul( fl.a ).mul( 0.35 ) ) ) ), 1.12 );
		// golden hour: a warm grade over all (highlights a little gold, shadows a little rose)
		return mix( graded, graded.mul( vec3( 1.08, 0.99, 0.84 ) ).add( vec3( 0.025, 0.008, 0 ) ), uGolden.mul( 0.8 ) ).add( fl.rgb );

	} )() } ) );
	const quads = { plain: display( gradedRT.texture ), shafts: display( godrays.output ),
		mask: new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: vec3( texture( godrays.maskTarget.texture, screenUV ).r ) } ) ) };

	// ---------------------------------------------------------------- lighting by time of day
	// the clock runs: stopped, normal (a day in 24 minutes: a game hour a minute) or fast (a day in 4 minutes); T steps
	const SPEEDS = [ { rate: 0, glyph: '❚❚', name: 'stopped' }, { rate: 1 / 60, glyph: '▶', name: 'normal' }, { rate: 0.1, glyph: '▶▶', name: 'fast' } ];
	let hour = cfg.time, speed = THREE.MathUtils.clamp( Math.round( num( 'speed', 1 ) ), 0, 2 );
	// days pass when the clock goes past midnight (time running, or [ ]); M / N: a day on / back
	let day = 0;
	const moon0 = num( 'moon', 0.45 ); // the moon's age at the start (0.45: waxing, nearly full)
	const moonAge = () => ( ( ( moon0 + ( day + ( hour - cfg.time ) / 24 ) / LUNAR ) % 1 ) + 1 ) % 1;
	// weather: how cloudy, drifting between clear spells and broken-to-heavy cloud over tens of minutes (two slow
	// waves; faster while time runs), and thinner at night — mostly clear skies for the stars. cover= fixes it
	leafLight.value = num( 'leafLight', leafLight.value );
	let weatherClock = num( 'weather', 0 );
	const fixedCover = q.has( 'cover' ) ? num( 'cover', 0.5 ) : null;
	const updateWeather = () => {

		const w = 0.5 + 0.32 * Math.sin( weatherClock / 430 + 2.2 ) + 0.2 * Math.sin( weatherClock / 170 + 4.4 );
		const night = 1 - THREE.MathUtils.smoothstep( sunAt( hour ).dir.y, - 0.1, 0.05 );
		cloudCover.value = fixedCover ?? THREE.MathUtils.smoothstep( w, 0.22, 0.95 ) * ( 1 - 0.7 * night );

	};
	updateWeather();

	// is the sun / moon above the hills, seen from the eye? The steepest terrain slope along its compass direction
	// (out to the map's edge, where hills ring it 30 m high) against its elevation; soft over its disc (~0.03 rad).
	// The shadow map covers 70 m around the player only: without this, a sun set behind the far ridge still lit the
	// valley, and its halo over the ridge still drew shafts ('light through the land')
	const bodyVisible = ( dir, eye ) => {

		const l = Math.hypot( dir.x, dir.z );
		if ( l < 1e-3 ) return dir.y > 0 ? 1 : 0;
		const dx = dir.x / l, dz = dir.z / l;
		let slope = - Infinity;
		for ( let t = 4; t < world.outer / 2; t *= 1.04 ) {

			const x = eye.x + dx * t, z = eye.z + dz * t;
			if ( Math.max( Math.abs( x ), Math.abs( z ) ) > world.outer / 2 ) break;
			slope = Math.max( slope, ( world.heightAt( x, z ) - eye.y ) / t );

		}

		return THREE.MathUtils.smoothstep( Math.atan2( dir.y, l ) - Math.atan( slope ), - 0.025, 0.035 );

	};

	const hemi = scene.children.find( ( o ) => o.isHemisphereLight );
	const SKY_ZEN_NIGHT = new THREE.Color( 0x0b1730 ), SKY_ZEN_DAY = new THREE.Color( 0x3f86d6 ), SKY_HOR_NIGHT = new THREE.Color( 0x1c2a44 ), SKY_HOR_DAY = new THREE.Color( 0xcfe6f2 ), SKY_HOR_GOLD = new THREE.Color( 0xf3c08a );
	const HEMI_SKY = hemi.color.clone(), HEMI_GROUND = hemi.groundColor.clone(), GOLD_SKY = new THREE.Color( 0xffc89a ), GOLD_GROUND = new THREE.Color( 0x8a6a40 );
	let sunVis = - 1, moonVis = - 1, keyBody = 'sun';
	const applySun = ( dt = 0 ) => {

		const age = moonAge();
		const s = sunAt( hour ), m = moonAt( hour, age );
		uMoonAge.value = age;
		uMoonLit.value = moonLight( age );
		const ease = ( v, target ) => ( v < 0 || dt === 0 ? target : v + ( target - v ) * Math.min( 1, dt * 8 ) );
		sunVis = ease( sunVis, bodyVisible( s.dir, camera.position ) );
		moonVis = ease( moonVis, bodyVisible( m.dir, camera.position ) );
		uSunDir.value.copy( s.dir );
		uSunCol.value.copy( s.col );
		uMoonDir.value.copy( m.dir );
		uSkyDay.value = THREE.MathUtils.smoothstep( s.dir.y, - 0.12, 0.08 );
		uNight.value = 1 - THREE.MathUtils.smoothstep( s.dir.y, - 0.1, 0.02 );
		// one shadowed light, the brighter of sun and moon (by elevation); they trade at dusk and dawn, when both are
		// faint. The hills shade it per pixel (world.js terrain shadow, the whole map); the shafts are drawn from the
		// eye, so they fade with what the eye sees of the sun or moon past the hills
		const sunC = s.strength, moonC = m.strength * uNight.value;
		const k = sunC >= moonC ? s : m, c = Math.max( sunC, moonC ), vis = k === s ? sunVis : moonVis;
		keyBody = k === s ? 'sun' : 'moon';
		sunDirUniform.value.copy( k.dir );
		sun.color.copy( k.col );
		sun.intensity = c;
		sunColorUniform.value.copy( k.col ).multiplyScalar( Math.min( 1, c / 1.2 ) ); // rim light
		hemi.intensity = 0.25 + 1.1 * uSkyDay.value;
		// golden hour: the sky fill peach above and warm below
		uGolden.value = s.golden * ( keyBody === 'sun' ? 1 : 0 );
		hemi.color.copy( HEMI_SKY ).lerp( GOLD_SKY, uGolden.value * 0.6 );
		// what the water reflects: the sky's zenith and horizon as painted (skyColor), the horizon warmed at golden hour
		skyZenithUniform.value.copy( SKY_ZEN_NIGHT ).lerp( SKY_ZEN_DAY, uSkyDay.value );
		skyHorizonUniform.value.copy( SKY_HOR_NIGHT ).lerp( SKY_HOR_DAY, uSkyDay.value ).lerp( SKY_HOR_GOLD, uGolden.value * 0.5 );
		hemi.groundColor.copy( HEMI_GROUND ).lerp( GOLD_GROUND, uGolden.value * 0.5 );
		// shafts from whichever lights the scene; the moon's boosted (its light is faint, its shafts are the point)
		const e = c * vis * ( k === s ? 1 : 3 );
		godrays.setSun( k.dir, [ k.col.r * e, k.col.g * e, k.col.b * e ] );
		exposure.value = 1 + 1.5 * ( 1 - uSkyDay.value );

	};

	// shadow map around the player, snapped to its texels (no shimmer while walking)
	const lightView = new THREE.Matrix4(), lightInv = new THREE.Matrix4(), tmp = new THREE.Vector3();
	const placeSun = ( center ) => {

		lightView.lookAt( new THREE.Vector3(), sunDirUniform.value.clone().negate(), new THREE.Vector3( 0, 1, 0 ) );
		lightInv.copy( lightView ).invert();
		tmp.copy( center ).applyMatrix4( lightInv );
		const texel = ( sun.shadow.camera.right - sun.shadow.camera.left ) / sun.shadow.mapSize.x;
		tmp.x = Math.round( tmp.x / texel ) * texel; tmp.y = Math.round( tmp.y / texel ) * texel;
		tmp.applyMatrix4( lightView );
		sun.target.position.copy( tmp );
		sun.position.copy( tmp ).addScaledVector( sunDirUniform.value, 200 );
		sun.target.updateMatrixWorld();

	};

	// ---------------------------------------------------------------- player
	const player = { x: world.spawn.x, z: world.spawn.z, y: 0, vy: 0, yaw: world.spawn.yaw, pitch: 0.05, fly: false, keys: new Set(), onGround: true, swim: false, crouchK: 0,
		// the moves (character.js poses them): crouch (C held, or the touch button), a dodge roll (Z: s left of it,
		// its direction), punches (left click: s since it began, which fist), a block (right button held)
		act: { crouch: false, crouchToggle: false, roll: 0, rollT: 0.62, rx: 0, rz: 0, punch: - 1, punchT: 0.36, side: 1, block: false } };
	// swimming: in water deeper than this (m), she floats there (her feet this far down), not wading
	const SWIM_DEPTH = 1.3;
	if ( q.has( 'pos' ) ) { const [ x, z ] = q.get( 'pos' ).split( ',' ).map( Number ); player.x = x; player.z = z; }
	player.yaw = num( 'yaw', player.yaw ); player.pitch = num( 'pitch', player.pitch );
	// the ground under the player: the terrain (in deeper water: wading at the surface), or a bridge's deck when the
	// player is on it or above it (a step's height below it counts: up a ramp) — not when wading under its arches
	const groundAt = ( x, z, y = Infinity ) => {

		const g = Math.max( world.heightAt( x, z ), SEA - SWIM_DEPTH ), d = world.deckAt( x, z );
		return d > g && y > d - 0.7 ? d : g;

	};
	player.y = groundAt( player.x, player.z );
	if ( q.has( 'y' ) ) { player.fly = true; player.y += num( 'y', 0 ); }
	const RADIUS = 0.35;
	let EYE = hero ? hero.eyeHeight : 1.65;
	// the camera: third person (behind her, orbiting with the mouse, pulled in where the ground is in the way) or
	// first person (her eyes; she's then seen only by her shadow). V switches; URL cam=1 starts in first person
	let thirdPerson = hero !== null && q.get( 'cam' ) !== '1', camDist = 3.6, frameDt = 1 / 60, camLift = 0, camClose = 0;
	const CAM_DIST = 3.8, CAM_TILT = 0.2;
	let CAM_HEIGHT = hero ? hero.eyeHeight + 0.05 : 1.5; // (looking a little down on her, over the grass)
	const setView = ( third ) => { thirdPerson = third && hero !== null; hero?.setFirstPerson( ! thirdPerson ); };
	setView( thirdPerson );
	hero?.setYaw( player.yaw + Math.PI ); // (facing where the camera looks)
	// swap the character for another VRM (a URL: a file in models/, or a dropped file's object URL); the camera
	// fits the new one's eyes. Resolves to whether it worked
	const setCharacter = async ( url, opts = {} ) => {

		const next = await loadCharacter( url, renderer, { light: sun, toon, ...heroLights, ...opts } ).catch( ( e ) => { console.warn( 'character:', e ); return null; } );
		if ( ! next ) return false;
		const third = hero === null || thirdPerson;
		hero?.dispose();
		hero = next;
		scene.add( hero.object );
		if ( creator ) creator.setAppearance( createAppearance( hero ) ); else creator = createCreator( { appearance: createAppearance( hero ), ...creatorOpts } );
		EYE = hero.eyeHeight; CAM_HEIGHT = hero.eyeHeight + 0.05;
		setView( third );
		hero.setYaw( player.yaw + Math.PI );
		return true;

	};
	window.addEventListener( 'dragover', ( e ) => e.preventDefault() );
	window.addEventListener( 'drop', async ( e ) => {

		e.preventDefault();
		const file = [ ...e.dataTransfer.files ].find( ( f ) => /\.vrm$/i.test( f.name ) );
		if ( ! file ) return;
		const url = URL.createObjectURL( file );
		const ok = await setCharacter( url );
		URL.revokeObjectURL( url );
		if ( ! ok ) hud.textContent = `couldn't load ${ file.name } as a VRM (see the console)`;

	} );
	const grid = new Map(), CELL = 8;
	for ( const c of world.colliders ) {

		const k = ( Math.floor( c[ 0 ] / CELL ) + 4096 ) * 8192 + Math.floor( c[ 1 ] / CELL ) + 4096;
		if ( ! grid.has( k ) ) grid.set( k, [] );
		grid.get( k ).push( c );

	}

	const collide = () => {

		const cx = Math.floor( player.x / CELL ), cz = Math.floor( player.z / CELL );
		for ( let i = - 1; i <= 1; i ++ ) for ( let j = - 1; j <= 1; j ++ ) for ( const [ x, z, r ] of grid.get( ( cx + i + 4096 ) * 8192 + cz + j + 4096 ) ?? [] ) {

			const dx = player.x - x, dz = player.z - z, d = Math.hypot( dx, dz ), m = r + RADIUS;
			if ( d < m && d > 1e-6 ) { player.x = x + dx / d * m; player.z = z + dz / d * m; }

		}

		const lim = world.half - 4;
		player.x = THREE.MathUtils.clamp( player.x, - lim, lim ); player.z = THREE.MathUtils.clamp( player.z, - lim, lim );

	};

	const update = ( dt ) => {

		const k = player.keys, st = player.stick, a = player.act;
		a.crouch = ! player.fly && ! player.swim && ( k.has( 'KeyC' ) || a.crouchToggle );
		const fighting = a.block || a.punch >= 0;
		const run = ( k.has( 'ShiftLeft' ) || k.has( 'ShiftRight' ) || ( st?.run ?? false ) ) && ! a.crouch && ! a.block;
		const speed = player.fly ? ( run ? 160 : 20 ) : player.swim ? ( run ? 4 : 2.4 ) : a.crouch ? 2 : 4.5 * ( run ? 2.2 : 1 ) * ( fighting ? 0.5 : 1 );
		if ( a.punch >= 0 && ( a.punch += dt ) > a.punchT ) a.punch = - 1;
		player.crouchK += ( ( a.crouch ? 1 : 0 ) - player.crouchK ) * ( 1 - Math.exp( - 12 * dt ) );
		let fx = 0, fz = 0;
		if ( k.has( 'KeyW' ) ) fz -= 1; if ( k.has( 'KeyS' ) ) fz += 1; if ( k.has( 'KeyA' ) ) fx -= 1; if ( k.has( 'KeyD' ) ) fx += 1;
		// keys: full speed; the touch joystick (touch.js): as far as it's tilted (a small dead zone)
		let amount = fx || fz ? 1 : 0;
		if ( ! amount && st ) { const m = Math.hypot( st.x, st.y ); if ( m > 0.12 ) { fx = st.x; fz = st.y; amount = Math.min( 1, ( m - 0.12 ) / 0.8 ); } }
		const len = Math.hypot( fx, fz ) || 1, s = Math.sin( player.yaw ), c = Math.cos( player.yaw );
		if ( a.roll > 0 ) {

			// rolling: its own direction, a burst easing off; the keys wait
			const v = 8 * ( 1 - 0.65 * ( 1 - a.roll / a.rollT ) );
			player.x += a.rx * v * dt; player.z += a.rz * v * dt;
			a.roll = Math.max( 0, a.roll - dt );

		} else {

			player.x += ( fx * c + fz * s ) / len * speed * amount * dt;
			player.z += ( - fx * s + fz * c ) / len * speed * amount * dt;

		}
		if ( ! player.fly ) collide();
		else { const lim = world.half - 4; player.x = THREE.MathUtils.clamp( player.x, - lim, lim ); player.z = THREE.MathUtils.clamp( player.z, - lim, lim ); }
		const ground = groundAt( player.x, player.z, player.y );
		if ( player.fly ) {

			if ( k.has( 'Space' ) ) player.y += speed * dt;
			if ( k.has( 'KeyC' ) ) player.y -= speed * dt;
			player.y = Math.max( player.y, ground );

		} else {

			if ( player.onGround && ! player.swim && a.roll <= 0 && k.has( 'Space' ) ) { player.vy = 5.2; player.onGround = false; }
			player.vy -= 16 * dt;
			player.y += player.vy * dt;
			if ( player.y <= ground ) { player.y = ground; player.vy = 0; player.onGround = true; }
			else if ( player.onGround && player.y - ground < 0.4 ) player.y = ground; // walking downhill
			// deep water (the ground there is the wading depth): swimming, unless on a bridge's deck
			player.swim = SEA - world.heightAt( player.x, player.z ) > SWIM_DEPTH && player.y <= SEA - SWIM_DEPTH + 0.01 && world.deckAt( player.x, player.z ) < player.y - 0.7;
			if ( player.swim ) a.roll = 0;

		}

	};

	// the moves' starts
	const moves = {
		punch: () => { const a = player.act; if ( player.fly || player.swim || a.roll > 0 || ( a.punch >= 0 && a.punch < a.punchT * 0.6 ) ) return; a.punch = 0; a.side = - a.side; },
		roll: () => {

			const a = player.act;
			if ( player.fly || player.swim || ! player.onGround || a.roll > 0 ) return;
			// toward where she's steered (keys or stick, relative to the camera), else the way she faces
			const k = player.keys, st = player.stick;
			let fx = ( k.has( 'KeyD' ) ? 1 : 0 ) - ( k.has( 'KeyA' ) ? 1 : 0 ), fz = ( k.has( 'KeyS' ) ? 1 : 0 ) - ( k.has( 'KeyW' ) ? 1 : 0 );
			if ( ! fx && ! fz && st && Math.hypot( st.x, st.y ) > 0.12 ) { fx = st.x; fz = st.y; }
			const s = Math.sin( player.yaw ), c = Math.cos( player.yaw );
			let rx = fx * c + fz * s, rz = - fx * s + fz * c;
			if ( ! fx && ! fz ) { const y = hero?.yaw ?? player.yaw + Math.PI; rx = Math.sin( y ); rz = Math.cos( y ); }
			const l = Math.hypot( rx, rz ) || 1;
			a.rx = rx / l; a.rz = rz / l; a.roll = a.rollT; a.punch = - 1;

		},
		block: ( on ) => { player.act.block = on; },
		crouch: () => { player.act.crouchToggle = ! player.act.crouchToggle; return player.act.crouchToggle; }
	};

	// ---------------------------------------------------------------- input
	const canvas = renderer.domElement;
	// mouse (captured): left punches, right (held) blocks
	canvas.addEventListener( 'mousedown', ( e ) => {

		if ( document.pointerLockElement !== canvas ) return;
		if ( e.button === 0 ) moves.punch();
		if ( e.button === 2 ) moves.block( true );

	} );
	window.addEventListener( 'mouseup', ( e ) => { if ( e.button === 2 ) moves.block( false ); } );
	canvas.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );
	start.textContent = touch ? 'tap to play' : 'click to walk';
	if ( q.get( 'overlay' ) === '0' ) { start.classList.add( 'hidden' ); help.style.display = 'none'; }
	// mouse: a click captures the pointer (pointer lock), Esc frees it and the overlay returns. Never on a touch
	// screen: a phone grants the lock to the tap, and then every touch goes to the canvas, none to the joystick;
	// going full screen ends the lock, which brought the overlay back
	if ( ! touch ) {

		start.addEventListener( 'click', () => canvas.requestPointerLock() );
		canvas.addEventListener( 'click', () => canvas.requestPointerLock() );
		document.addEventListener( 'pointerlockchange', () => start.classList.toggle( 'hidden', document.pointerLockElement === canvas ) );

	}
	// the clock: a click or tap does what T does (time stopped / normal / fast)
	const cycleTime = () => { speed = ( speed + 1 ) % SPEEDS.length; };
	document.getElementById( 'clock' ).addEventListener( 'click', ( e ) => { e.stopPropagation(); cycleTime(); } );
	// the readout (top left): fps and CPU time; a tap or click on it (or I, or URL hud=1) opens the menu (menu.js):
	// the full readout and every setting — the keys' and the phone tests' (those built at load reload the page)
	const near = ( list, v ) => list.reduce( ( b, x, i ) => ( Math.abs( Math.log( x / v ) ) < Math.abs( Math.log( list[ b ] / v ) ) ? i : b ), 0 );
	const FARS = [ 1000, 4000, 12000, 24000 ], HOURS = [ 6.5, 9, 12, 17.5, 19.2, 23 ];
	const onOff = [ 'off', 'on' ];
	const menu = createMenu( [
		{ heading: 'view' },
		{ label: 'camera', options: [ 'third person', 'first person' ], get: () => ( thirdPerson ? 0 : 1 ), set: ( i ) => setView( i === 0 ) },
		{ label: 'view distance', options: [ '1 km', '4 km', '12 km', '24 km' ], get: () => near( FARS, camera.far ), set: ( i ) => { camera.far = FARS[ i ]; camera.updateProjectionMatrix(); uFar.value = camera.far; } },
		{ label: 'fly', options: onOff, get: () => ( player.fly ? 1 : 0 ), set: ( i ) => { player.fly = i === 1; player.vy = 0; } },
		{ heading: 'time' },
		{ label: 'time speed', options: SPEEDS.map( ( s ) => s.name ), get: () => speed, set: ( i ) => { speed = i; } },
		{ label: 'time of day', options: [ 'dawn', 'morning', 'noon', 'evening', 'sunset', 'night' ], get: () => HOURS.findIndex( ( h ) => Math.abs( h - hour ) < 0.05 ), set: ( i ) => { hour = HOURS[ i ]; } },
		{ label: 'day (moon)', options: [ '◀ back', 'next ▶' ], get: () => - 1, set: ( i ) => { day += i ? 1 : - 1; } },
		{ heading: 'effects (applied at once)' },
		{ label: 'sun shafts', options: onOff, get: () => ( godrays.enabled ? 1 : 0 ), set: ( i ) => { godrays.enabled = i === 1; } },
		{ label: 'ambient occlusion', options: [ 'off', 'on', 'AO only' ], get: () => aoMode, set: ( i ) => { aoMode = i; } },
		{ label: 'outlines', options: onOff, get: () => uOutlines.value, set: ( i ) => { uOutlines.value = i; } },
		{ label: 'clouds', options: onOff, get: () => ( cloudsOn.value > 0 ? 1 : 0 ), set: ( i ) => { cloudsOn.value = i; } },
		{ label: 'lens flare', options: onOff, get: () => ( flareOn ? 1 : 0 ), set: ( i ) => { flareOn = i === 1; } },
		{ label: 'shadow updates', options: [ 'every frame', 'every 2nd' ], get: () => shadowEvery - 1, set: ( i ) => { shadowEvery = i + 1; } },
		{ label: 'sun shadows', options: onOff, get: () => ( sun.castShadow ? 1 : 0 ), set: ( i ) => { sun.castShadow = i === 1; } },
		{ label: 'trees (test)', options: [ 'hidden', 'shown' ], get: () => ( world.treeMeshes[ 0 ]?.visible === false ? 0 : 1 ), set: ( i ) => { for ( const m of world.treeMeshes ) m.visible = i === 1; } },
		{ label: 'fog', options: FOGS.map( ( f ) => f.name ), get: () => fogIndex, set: ( i ) => { fogIndex = i; applyFog(); } },
		{ heading: 'performance (reload)' },
		{ label: 'grass', options: [ 'full', 'low', 'off' ], values: [ 'full', 'low', 'off' ], param: 'grass', def: cfg.grass },
		{ label: 'grass wind', options: onOff, values: [ '0', '1' ], param: 'wind', def: '1' },
		{ label: 'far trees', options: [ 'real', 'impostors' ], values: [ '0', '1' ], param: 'impostors', def: cfg.impostors ? '1' : '0' },
		{ label: 'resolution', options: [ '100 %', '75 %', '50 %' ], values: [ '1', '0.75', '0.5' ], param: 'res', def: touch ? '0.75' : '1' },
		{ label: 'shadow detail', options: [ '4096', '2048', '1024' ], values: [ '4096', '2048', '1024' ], param: 'shadow', def: String( shadowSize ) },
		{ label: 'shadow distance', options: [ '70 m (one map)', '300 m (3 cascades)' ], values: [ '0', '3' ], param: 'csm', def: touch ? '0' : '3' },
		{ label: 'anti-aliasing', options: [ 'off', '4× MSAA' ], values: [ '1', '4' ], param: 'msaa', def: '4' },
		{ heading: 'character' },
		{ label: 'look', action: () => toggleCreator(), text: 'edit (B)' },
		{ heading: 'benchmark' },
		{ label: 'what costs what here', action: () => benchmark(), text: 'run (1–2 min, hold still)' },
		{ label: 'reset all', action: () => { location.replace( location.pathname ); }, text: 'defaults ↻' }
	] );
	// the benchmark (bench.js): each part off in turn, from where the player stands; the report in a panel to copy
	const benchPanel = document.createElement( 'div' );
	benchPanel.id = 'bench'; benchPanel.hidden = true;
	benchPanel.innerHTML = '<pre></pre><div class="buttons"><button class="copy">copy</button><button class="close">close</button></div>';
	document.body.appendChild( benchPanel );
	for ( const t of [ 'click', 'pointerdown' ] ) benchPanel.addEventListener( t, ( e ) => e.stopPropagation() );
	const benchText = benchPanel.querySelector( 'pre' );
	const selectReport = () => { const r = document.createRange(); r.selectNodeContents( benchText ); const sel = getSelection(); sel.removeAllRanges(); sel.addRange( r ); };
	benchPanel.querySelector( '.copy' ).addEventListener( 'click', () => {

		const b = benchPanel.querySelector( '.copy' );
		// (the clipboard needs https and a tap; where it's refused, the report is selected for the phone's own copy)
		const done = () => { b.textContent = 'copied'; };
		const fallback = () => { selectReport(); b.textContent = 'selected: copy it'; try { if ( document.execCommand( 'copy' ) ) done(); } catch ( e ) { /* the selection stays */ } };
		if ( navigator.clipboard?.writeText ) navigator.clipboard.writeText( benchText.textContent ).then( done, fallback ); else fallback();

	} );
	benchPanel.querySelector( '.close' ).addEventListener( 'click', () => { benchPanel.hidden = true; } );
	let benching = false;
	const benchmark = async () => {

		if ( benching ) return;
		benching = true;
		menu.toggle( false );
		benchPanel.hidden = false; benchPanel.querySelector( '.buttons' ).hidden = true; benchPanel.querySelector( '.copy' ).textContent = 'copy';
		const speed0 = speed; speed = 0;
		const hide = ( list ) => () => { const was = list.map( ( m ) => m.visible ); for ( const m of list ) m.visible = false; return () => list.forEach( ( m, i ) => { m.visible = was[ i ]; } ); };
		const set = ( get, put, value ) => () => { const was = get(); put( value ); return () => put( was ); };
		const leaves = world.forest.meshes.filter( ( m ) => [ 'broadleaf', 'bush', 'conifer' ].includes( m.name ) );
		const steps = [
			[ 'sun shadows', set( () => sun.castShadow, ( v ) => { sun.castShadow = v; }, false ) ],
			[ 'sun shafts', set( () => godrays.enabled, ( v ) => { godrays.enabled = v; }, false ) ],
			[ 'ambient occlusion', set( () => aoMode, ( v ) => { aoMode = v; }, 0 ) ],
			[ 'outlines', set( () => uOutlines.value, ( v ) => { uOutlines.value = v; }, 0 ) ],
			[ 'clouds', set( () => cloudsOn.value, ( v ) => { cloudsOn.value = v; }, 0 ) ],
			[ 'all trees and bushes', hide( world.treeMeshes ) ],
			[ 'leaves (near trees, bushes)', hide( leaves ) ],
			[ 'shadows on the leaves', () => { for ( const m of leaves ) m.receiveShadow = false; return () => { for ( const m of leaves ) m.receiveShadow = true; }; } ],
			[ 'far tree cards', hide( world.forest.cards ) ],
			[ 'grass', hide( world.parts.grass ) ],
			[ 'flowers', hide( world.parts.flowers ) ],
			[ 'rocks', hide( world.parts.rocks ) ],
			...( hero ? [ [ 'character', hide( [ hero.vrm.scene ] ) ] ] : [] )
		];
		const report = await runBenchmark( {
			steps,
			sample: () => ( { gpu: gpuTimed ? gpuRender + gpuCompute : null, render: gpuRender, compute: gpuCompute, cpu: cpuMs } ),
			onProgress: ( t ) => { benchText.textContent = t; }
		} );
		speed = speed0;
		benchText.textContent = `${ W }×${ H }, at ${ player.x.toFixed( 0 ) }, ${ player.z.toFixed( 0 ) }\n${ report }`;
		benchPanel.querySelector( '.buttons' ).hidden = false;
		benching = false;

	};
	// the creator: the camera turns to face her (third person), the mouse is freed to use the panel
	const toggleCreator = ( v ) => {

		if ( ! creator ) return;
		creator.toggle( v );
		document.body.classList.toggle( 'creating', creator.open ); // (hides the touch controls and the overlay)
		if ( ! creator.open ) return;
		menu.toggle( false );
		if ( document.pointerLockElement ) document.exitPointerLock();
		setView( true );
		player.yaw = hero.yaw; player.pitch = - 0.02;

	};
	const toggleMenu = () => {

		menu.toggle();
		if ( menu.open && document.pointerLockElement ) document.exitPointerLock(); // (to click in it)

	};
	hud.addEventListener( 'click', ( e ) => { e.stopPropagation(); toggleMenu(); } );
	if ( q.get( 'hud' ) === '1' ) menu.toggle( true );
	// touch screens: no pointer lock — a tap starts; the joystick, look area and buttons (touch.js)
	if ( touch ) {

		help.style.display = 'none';
		// a tap starts: full screen and locked to landscape where the browser allows it (Android Chrome; an iPhone
		// can't lock, the rotate notice in index.html asks instead)
		start.addEventListener( 'click', () => {

			start.classList.add( 'hidden' );
			const el = document.documentElement;
			if ( ! document.fullscreenElement && el.requestFullscreen ) el.requestFullscreen( { navigationUI: 'hide' } ).then( () => screen.orientation?.lock?.( 'landscape' ) ).catch( () => {} );

		} );
		setupTouch( {
			player,
			look: ( dx, dy ) => { player.yaw -= dx * 0.006; player.pitch = THREE.MathUtils.clamp( player.pitch - dy * 0.006, - 1.5, 1.5 ); },
			toggleView: () => setView( ! thirdPerson ),
			toggleFly: () => { player.fly = ! player.fly; player.vy = 0; },
			moves,
			openCreator: hero ? () => toggleCreator() : null
		} );

	}
	document.addEventListener( 'mousemove', ( e ) => {

		if ( document.pointerLockElement !== canvas ) return;
		player.yaw -= e.movementX * 0.0022;
		player.pitch = THREE.MathUtils.clamp( player.pitch - e.movementY * 0.0022, - 1.5, 1.5 );

	} );
	window.addEventListener( 'keydown', ( e ) => {

		player.keys.add( e.code );
		switch ( e.code ) {

			case 'KeyF': player.fly = ! player.fly; player.vy = 0; break;
			case 'KeyZ': if ( ! e.repeat ) moves.roll(); break;
			case 'KeyB': toggleCreator(); break;
			case 'KeyT': cycleTime(); break;
			case 'KeyI': toggleMenu(); break;
			case 'KeyM': day ++; break;
			case 'KeyN': day --; break;
			case 'KeyR': godrays.enabled = ! godrays.enabled; break;
			case 'KeyV': setView( ! thirdPerson ); break;
			case 'KeyJ': view = 1 - view; break;
			case 'KeyG': fogIndex = ( fogIndex + 1 ) % FOGS.length; applyFog(); break;
			case 'KeyK': aoMode = ( aoMode + 1 ) % 3; break;
			case 'KeyL': flareOn = ! flareOn; break;
			case 'KeyU': cloudsOn.value = cloudsOn.value > 0 ? 0 : 1; break;
			case 'KeyO': uOutlines.value = 1 - uOutlines.value; break;
			case 'KeyH': help.style.display = help.style.display === 'none' ? '' : 'none'; break;
			case 'Minus': case 'Equal': camera.far = THREE.MathUtils.clamp( camera.far * ( e.code === 'Equal' ? 2 : 0.5 ), 250, 32000 ); camera.updateProjectionMatrix(); uFar.value = camera.far; break;
			case 'Comma': case 'Period': if ( pipeline.isMeshletDrawingPipeline ) pipeline.lodThreshold = THREE.MathUtils.clamp( pipeline.lodThreshold * ( e.code === 'Period' ? 2 : 0.5 ), 0.125, 64 ); break;
			case 'KeyP': console.log( `pos=${ player.x.toFixed( 2 ) },${ player.z.toFixed( 2 ) }${ player.fly ? '&y=' + ( player.y - world.heightAt( player.x, player.z ) ).toFixed( 1 ) : '' }&yaw=${ player.yaw.toFixed( 3 ) }&pitch=${ player.pitch.toFixed( 3 ) }&time=${ hour.toFixed( 2 ) }` ); break;

		}

	} );
	window.addEventListener( 'keyup', ( e ) => player.keys.delete( e.code ) );
	window.addEventListener( 'blur', () => { player.keys.clear(); moves.block( false ); } );

	// ---------------------------------------------------------------- frame
	const frame = () => {

		if ( hero ) { EYE = hero.eyeHeight; CAM_HEIGHT = EYE + 0.05; } // (her height: the creator)
		if ( thirdPerson ) {

			const pitch = THREE.MathUtils.clamp( player.pitch - CAM_TILT, - 1.25, 0.9 ), cp = Math.cos( pitch );
			const fx = - Math.sin( player.yaw ) * cp, fy = Math.sin( pitch ), fz = - Math.cos( player.yaw ) * cp;
			// (swimming: aimed higher than her head, just over the water — room for the camera above the surface)
			camLift += ( ( player.swim ? Math.max( 0, SEA + 0.85 - ( player.y + CAM_HEIGHT ) ) : 0 ) - camLift ) * ( 1 - Math.exp( - 4 * frameDt ) );
			// (the creator open: in close, on her middle)
			camClose += ( ( creator?.open ? 1 : 0 ) - camClose ) * ( 1 - Math.exp( - 5 * frameDt ) );
			const want = CAM_DIST - 1.5 * camClose;
			const tx = player.x, ty = player.y + CAM_HEIGHT - 0.45 * player.crouchK + camLift - 0.6 * camClose * ( hero?.eyeHeight ?? 1.5 ) / 1.5, tz = player.z;
			let d = want;
			for ( let i = 1; i <= 24; i ++ ) {

				const t = want * i / 24;
				// (above the ground, and above the water: its surface is seen from above only — under it, she'd swim in the sky)
				if ( Math.max( groundAt( tx - fx * t, tz - fz * t ) + 0.4, SEA + 0.3 ) > ty - fy * t ) { d = Math.max( 0.7, t - want / 24 ); break; }

			}
			camDist = d < camDist ? d : camDist + ( d - camDist ) * ( 1 - Math.exp( - 4 * frameDt ) ); // in at once, out gently
			camera.position.set( tx - fx * camDist, ty - fy * camDist, tz - fz * camDist );
			camera.rotation.set( pitch, player.yaw, 0 );

		} else {

			camera.position.set( player.x, player.y + EYE - 0.55 * player.crouchK, player.z );
			camera.rotation.set( player.pitch, player.yaw, 0 );

		}
		camera.updateMatrixWorld();
		uProjInv.value.copy( camera.projectionMatrixInverse );
		uCamWorld.value.copy( camera.matrixWorld );
		uCamPos.value.copy( camera.position );
		camera.getWorldDirection( uCamFwd.value );
		// the sun on screen (for the flare and glare)
		tmp.copy( uSunDir.value ).multiplyScalar( 1000 ).add( camera.position ).project( camera );
		const front = uSunDir.value.dot( uCamFwd.value ) > 0;
		uSunUV.value.set( front ? tmp.x * 0.5 + 0.5 : - 9, front ? 0.5 - tmp.y * 0.5 : - 9 );
		const day = horizonFade( uSunDir.value.y ) * ( keyBody === 'sun' ? 1 : 0 );
		uFlare.value = flareOn ? day * sunVis * Math.min( 1, uSunCol.value.g * 1.4 ) : 0;
		const centre = front ? 1 - THREE.MathUtils.smoothstep( Math.hypot( tmp.x * W / H, tmp.y ), 0.1, 1.3 ) : 0;
		uGlare.value += ( day * sunVis * centre - uGlare.value ) * 0.12;
		if ( shadowN ++ % shadowEvery === 0 ) { placeSun( camera.position ); sun.shadow.needsUpdate = true; if ( csm ) for ( const l of csm.lights ) l.shadow.needsUpdate = true; }
		world.updateTerrainShadow( renderer );
		world.update( camera.position );

		if ( heroLight && hero ) heroLight.update( hero.object.getWorldPosition( tmp ).setY( hero.object.position.y + hero.eyeHeight * 0.55 ) );
		renderer.setRenderTarget( sceneRT );
		renderer.setMRT( sceneMRT );
		renderer.render( scene, camera );
		renderer.setMRT( null );
		renderer.setRenderTarget( gradedRT );
		gradeQuads[ aoMode ].render( renderer );
		renderer.setRenderTarget( null );
		if ( view === 1 ) { const e = godrays.enabled; godrays.enabled = true; godrays.render( renderer, camera ); godrays.enabled = e; quads.mask.render( renderer ); return; }
		godrays.render( renderer, camera );
		( godrays.active ? quads.shafts : quads.plain ).render( renderer );

	};

	const clockEl = document.getElementById( 'clock' ), clockTime = clockEl.querySelector( '.time' ), clockSpeed = clockEl.querySelector( '.speed' ), clockOrb = clockEl.querySelector( '.orb' ), clockShown = { hm: - 1, speed: - 1 };
	clockEl.hidden = false;
	let last = performance.now(), fpsT = last, fpsN = 0, fps = 0, n = 0, cpuMs = 0;
	// GPU time a frame (render passes + compute: the meshlet culling), from timestamp queries resolved every frame
	// (the pool holds a few frames); null where the device has none
	const gpuTimed = renderer.backend.trackTimestamp === true;
	let gpuRender = 0, gpuCompute = 0, gpuMs = 0;
	const readGpu = () => {

		if ( ! gpuTimed ) return;
		renderer.resolveTimestampsAsync( 'render' ).then( ( v ) => { if ( v ) gpuRender = v; } );
		renderer.resolveTimestampsAsync( 'compute' ).then( ( v ) => { if ( v ) gpuCompute = v; } );
		gpuMs = gpuMs * 0.9 + ( gpuRender + gpuCompute ) * 0.1;

	};
	const gpuText = () => ( gpuTimed ? `   GPU ${ gpuMs.toFixed( 1 ) } ms` : '   GPU –' );
	const loop = () => {

		if ( window.__pauseLoop ) { requestAnimationFrame( loop ); return; } // (tests drive frame() themselves)

		const now = performance.now(), dt = Math.min( 0.05, ( now - last ) / 1000 );
		last = now;
		update( dt );
		frameDt = dt;
		const aim = player.act.block || player.act.punch >= 0;
		hero?.update( dt, player, { face: thirdPerson && ! aim ? null : player.yaw + Math.PI, aim } );
		world.time.value += dt;
		const hour0 = hour;
		if ( player.keys.has( 'BracketLeft' ) || player.keys.has( 'BracketRight' ) || speed > 0 ) {

			hour += ( ( player.keys.has( 'BracketRight' ) ? 1.5 : 0 ) - ( player.keys.has( 'BracketLeft' ) ? 1.5 : 0 ) ) * dt + SPEEDS[ speed ].rate * dt;
			if ( hour >= 24 ) { hour -= 24; day ++; } else if ( hour < 0 ) { hour += 24; day --; }

		}

		weatherClock += dt + Math.abs( ( ( hour - hour0 + 36 ) % 24 ) - 12 ) * 250; // (a game hour: 250 s of weather)
		updateWeather();

		applySun( dt ); // every frame: the hills hide the sun or moon as the player moves

		// the clock (bottom right): the time, the sun or the moon, the speed
		const hm = Math.floor( hour ) * 60 + Math.floor( ( hour % 1 ) * 60 );
		if ( hm !== clockShown.hm || speed !== clockShown.speed ) {

			clockShown.hm = hm; clockShown.speed = speed;
			clockTime.textContent = `${ String( Math.floor( hm / 60 ) ).padStart( 2, '0' ) }:${ String( hm % 60 ).padStart( 2, '0' ) }`;
			clockSpeed.textContent = SPEEDS[ speed ].glyph;
			clockEl.title = `time ${ SPEEDS[ speed ].name } (T)`;

		}
		clockOrb.className = 'orb ' + ( uSunDir.value.y > - 0.02 ? 'sun' : 'moon' );

		const c0 = performance.now();
		frame();
		cpuMs = cpuMs * 0.9 + ( performance.now() - c0 ) * 0.1;
		readGpu();
		n ++; fpsN ++;
		if ( now - fpsT > 500 ) { fps = fpsN * 1000 / ( now - fpsT ); fpsT = now; fpsN = 0; }
		if ( n % 15 === 0 ) {

			const info = pipeline.isMeshletDrawingPipeline ? pipeline.info : null;
			const hh = Math.floor( hour ), mm = Math.floor( ( hour - hh ) * 60 );
			const ct = world.counts;
			hud.textContent = `${ fps.toFixed( 0 ) } fps   CPU ${ cpuMs.toFixed( 1 ) } ms${ gpuText() }  ${ menu.open ? '✕' : '☰' }`;
			if ( menu.open ) menu.setStats( [
				`${ fps.toFixed( 0 ) } fps   CPU ${ cpuMs.toFixed( 1 ) } ms${ gpuText() } (render ${ gpuRender.toFixed( 1 ) }, compute ${ gpuCompute.toFixed( 1 ) })   ${ W }×${ H }   pipeline ${ cfg.pipeline }${ info ? `   clusters ${ info.clusters }   triangles ${ ( info.triangles / 1e6 ).toFixed( 2 ) } M` : '' }`,
				`time ${ String( hh ).padStart( 2, '0' ) }:${ String( mm ).padStart( 2, '0' ) } (${ SPEEDS[ speed ].name })   sun shafts ${ godrays.enabled ? 'on' : 'off' }${ view ? ' (mask view)' : '' }   moon: ${ phaseName( moonAge() ) } ${ ( moonLitFraction( moonAge() ) * 100 ).toFixed( 0 ) } % lit (day ${ day })   light: ${ keyBody } (sun ${ ( sunVis * 100 ).toFixed( 0 ) } % / moon ${ ( moonVis * 100 ).toFixed( 0 ) } % above the hills)   outlines ${ uOutlines.value ? 'on' : 'off' }   fog: ${ FOGS[ fogIndex ].name }   clouds ${ cloudsOn.value > 0 ? ( cloudCover.value * 100 ).toFixed( 0 ) + ' %' + ( fixedCover === null ? ' (weather)' : '' ) : 'off' }   AO ${ [ 'off', 'on', 'only' ][ aoMode ] }   ${ player.fly ? 'fly' : 'walk' }`,
				`view distance ${ ( camera.far / 1000 ).toFixed( camera.far < 1000 ? 2 : 1 ) } km   LOD threshold ${ pipeline.isMeshletDrawingPipeline ? pipeline.lodThreshold : '–' } px   at ${ player.x.toFixed( 0 ) }, ${ player.z.toFixed( 0 ) }  altitude ${ ( player.y ).toFixed( 0 ) } m`,
				`world ${ world.size / 1000 } km (terrain to ${ world.outer / 1000 } km): ${ ct.tiles } terrain tiles, ${ ( ct.terrainTris / 1e6 ).toFixed( 1 ) } M triangles at full detail   trees ${ ct.broadleaf + ct.conifer }   cacti ${ ct.cacti }   rocks ${ ct.rocks }   grass blades ${ ( world.tufts / 1e6 ).toFixed( 2 ) } M   generated in ${ ( buildMs / 1000 ).toFixed( 1 ) } s`
			].join( '\n' ) );
			if ( menu.open ) menu.refresh();

		}

		requestAnimationFrame( loop );

	};

	// before the first frame, behind the loading text: build every geometry's meshlet clusters (otherwise built over
	// the first seconds, the world meanwhile drawn without GPU culling: ~300 ms frames) and compile the scene's
	// shaders in the background, for the scene pass's target and outputs (otherwise compiled in the first frames,
	// twice — the standard pipeline's, then the meshlet pipeline's — stalling the GPU for seconds each time)
	loading( 'preparing shaders', 0.95 );
	camera.position.set( player.x, player.y + EYE, player.z );
	camera.rotation.set( player.pitch, player.yaw, 0 );
	camera.updateMatrixWorld();
	if ( pipeline.isMeshletDrawingPipeline ) await pipeline.prepareAsync( scene, camera );
	renderer.setRenderTarget( sceneRT );
	renderer.setMRT( sceneMRT );
	await renderer.compileAsync( scene, camera );
	renderer.setMRT( null );
	renderer.setRenderTarget( null );
	// then a few whole frames, each waited for: what compileAsync doesn't reach (the shadow passes, the post chain,
	// the terrain's shadow) compiles here, still behind the loading text
	for ( let i = 0; i < 4; i ++ ) { frame(); await device.queue.onSubmittedWorkDone(); }
	start.textContent = touch ? 'tap to play' : 'click to walk';

	frame();
	window.__forest = { csm, get gpu() { return { render: gpuRender, compute: gpuCompute }; }, setCharacter, get hero() { return hero; }, renderer, world, player, camera, godrays, pipeline, frame, sceneRT, gradedRT, get hour() { return hour; }, set hour( h ) { hour = h; applySun(); }, get sunVis() { return sunVis; }, get moonDir() { return uMoonDir.value; }, get day() { return day; }, set day( d ) { day = d; applySun(); }, get moonAge() { return moonAge(); }, get moonVis() { return moonVis; }, get keyBody() { return keyBody; }, linearTexture: () => renderer.backend.get( godrays.active ? godrays.output : gradedRT.texture ).texture };
	window.renderer = renderer; // tools/page-eval.mjs waits for it
	requestAnimationFrame( loop );

}

main().catch( ( e ) => { console.error( e ); hud.textContent = String( e.stack ?? e ); start.textContent = 'error — see the top left'; } );
