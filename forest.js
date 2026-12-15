// Trees for a big world. The meshlet pipeline's levels of detail stop at one cluster (64 triangles) per mesh, and a
// tree is two or three meshes (wood, leaves, the shadow stand-in): a far tree a few pixels across still costs ~130
// triangles and the culling of its clusters, every frame, for each of ~170 000 trees — what a phone can't afford
// looking over a forest. So, as open-world games do:
//   - near: the real trees (meshlets, shadows, sway) in a ring of chunks around the player, refilled as the player
//     crosses chunks (the grass's scheme). Bushes too (no far version: a few pixels at that distance)
//   - far: an impostor per tree — one card, 2 triangles, turned to the camera about the vertical, showing the tree as
//     baked at load from VIEWS sides (orthographic, level): its colour and its normals (tree space) in two atlases. Lit
//     at runtime like the trees (toon bands, sun, hills' and clouds' shadow via receivedShadowNode, world.js), tinted
//     per tree where the bake marked leaves. Drawn without the meshlet pipeline (the geometry has no normal attribute,
//     which the pipeline requires): plain instanced draws, one per 1 km tile, frustum culled by tile. A tree in the
//     near ring collapses its card to a point (no area, dropped before rasterizing); so do trees under ~1.5 px.
import * as THREE from 'three/webgpu';
import { Fn, vec2, vec3, vec4, float, int, uniform, uniformArray, texture, uv, positionGeometry, positionWorld, normalWorld, cameraPosition,
	cameraViewMatrix, attribute, sin, cos, atan, floor, abs, max, min, mod, round, mix, step, length, dFdx, dFdy, log2, mrt, normalView } from 'three/tsl';

const VIEWS = 8;

/**
 * @param {Object} o
 * @param {THREE.WebGPURenderer} o.renderer
 * @param {THREE.Scene} o.scene
 * @param {Array} o.kinds — { name, list: [ { x, y, z, s, rot, hue } ], parts: [ { geo, mat, colors?, leaf?, cast?, shadowOnly?, cutout? } ],
 *   dy = 0, scale = 1, impostor = true }: the parts drawn at ( x, y + dy·s, z ), turned by rot, scaled by scale·s
 * @param {number} o.half — the world's half size, m
 * @param {number} [o.chunk=48] — the ring's chunks, m
 * @param {number} [o.ring=3] — chunks out from the player's (a 7 × 7 block)
 * @param {number} [o.cell=192] — an atlas cell, px
 * @param {THREE.Texture} o.gradientMap — the toon bands (world.js)
 * @param {Function} [o.rim] — ( strength ) => the rim light's emissive node (world.js)
 * @param {boolean} [o.impostors=true] — false: every tree real (meshlets), all placed once; no ring, no bake
 */
export function createForest( { renderer, scene, kinds, half, chunk = 48, ring = 3, cell = 192, gradientMap, rim = null, impostors = true } ) {

	const q = new THREE.Quaternion(), up = new THREE.Vector3( 0, 1, 0 ), v = new THREE.Vector3(), sv = new THREE.Vector3(), m4 = new THREE.Matrix4();
	const zero = new THREE.Matrix4().makeScale( 0, 0, 0 );
	const pick = ( arr, t ) => arr[ Math.floor( t * arr.length ) % arr.length ];
	const tint = ( colors, hue ) => pick( colors, hue ).clone().offsetHSL( ( hue - 0.5 ) * 0.03, 0, ( hue - 0.5 ) * 0.08 );
	const C0 = Math.floor( - half / chunk ), CN = Math.floor( half / chunk ) - C0 + 1; // chunk index offset, count per side
	const chunkOf = ( x ) => Math.floor( x / chunk ) - C0;

	// ---- near: per kind, its trees by chunk; the meshes sized for the fullest ring
	const meshes = [];
	for ( const kind of kinds ) {

		kind.dy ??= 0; kind.scale ??= 1;
		kind.byChunk = new Map();
		const counts = new Int32Array( CN * CN );
		for ( const t of kind.list ) {

			const cx = chunkOf( t.x ), cz = chunkOf( t.z ), key = cz * CN + cx;
			counts[ key ] ++;
			let a = kind.byChunk.get( key );
			if ( ! a ) kind.byChunk.set( key, a = [] );
			a.push( t );

		}

		// the fullest ( 2 ring + 1 )² block (summed-area table)
		const S = new Int32Array( ( CN + 1 ) * ( CN + 1 ) ), W = CN + 1;
		for ( let z = 0; z < CN; z ++ ) for ( let x = 0; x < CN; x ++ ) S[ ( z + 1 ) * W + x + 1 ] = counts[ z * CN + x ] + S[ z * W + x + 1 ] + S[ ( z + 1 ) * W + x ] - S[ z * W + x ];
		let capacity = 1;
		const n = 2 * ring + 1;
		for ( let z = 0; z + n <= CN; z ++ ) for ( let x = 0; x + n <= CN; x ++ ) capacity = Math.max( capacity, S[ ( z + n ) * W + x + n ] - S[ z * W + x + n ] - S[ ( z + n ) * W + x ] + S[ z * W + x ] );
		if ( CN < n || ! impostors ) capacity = Math.max( capacity, kind.list.length );

		kind.meshes = kind.parts.map( ( part ) => {

			const mesh = new THREE.InstancedMesh( part.geo, part.mat, capacity );
			for ( let i = 0; i < capacity; i ++ ) mesh.setMatrixAt( i, zero );
			if ( part.colors ) for ( let i = 0; i < capacity; i ++ ) mesh.setColorAt( i, part.colors[ 0 ] );
			mesh.castShadow = part.cast ?? true; mesh.receiveShadow = true;
			if ( part.shadowOnly ) mesh.layers.set( 1 );
			mesh.frustumCulled = false;
			if ( kind.name && ! part.shadowOnly ) mesh.name = part.leaf ? kind.name : '';
			scene.add( mesh );
			meshes.push( mesh );
			return mesh;

		} );

	}

	let lastKey = null;
	const center = { x: 1e9, z: 1e9 };
	const fillRing = ( pcx, pcz ) => {

		for ( const kind of kinds ) {

			let i = 0;
			const arrs = kind.meshes.map( ( m ) => m.instanceMatrix.array );
			const cols = kind.meshes.map( ( m, k ) => ( kind.parts[ k ].colors ? m.instanceColor.array : null ) );
			for ( let dz = - ring; dz <= ring; dz ++ ) for ( let dx = - ring; dx <= ring; dx ++ ) {

				const cx = pcx + dx, cz = pcz + dz;
				if ( cx < 0 || cz < 0 || cx >= CN || cz >= CN ) continue;
				const list = kind.byChunk.get( cz * CN + cx );
				if ( ! list ) continue;
				for ( const t of list ) {

					q.setFromAxisAngle( up, t.rot );
					m4.compose( v.set( t.x, t.y + kind.dy * t.s, t.z ), q, sv.setScalar( kind.scale * t.s ) );
					for ( let k = 0; k < arrs.length; k ++ ) {

						m4.toArray( arrs[ k ], i * 16 );
						if ( cols[ k ] ) { t.tint ??= tint( kind.parts[ k ].colors, t.hue ); t.tint.toArray( cols[ k ], i * 3 ); }

					}

					i ++;

				}

			}

			for ( const a of arrs ) for ( let j = i; j < a.length / 16; j ++ ) zero.toArray( a, j * 16 );
			for ( const m of kind.meshes ) { m.instanceMatrix.needsUpdate = true; if ( m.instanceColor ) m.instanceColor.needsUpdate = true; }

		}

	};

	// without impostors: every tree placed once (the whole map as one ring)
	if ( ! impostors ) {

		const all = Math.ceil( CN / 2 ), mid = Math.floor( CN / 2 );
		const r0 = ring; ring = all; fillRing( mid, mid ); ring = r0;
		return { meshes, cards: [], update() {} };

	}

	// ---- far: the bake
	const imp = kinds.filter( ( k ) => k.impostor !== false );
	const K = imp.length;
	const atlasOpts = { depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter };
	const colorAtlas = new THREE.RenderTarget( VIEWS * cell, K * cell, atlasOpts );
	colorAtlas.texture.colorSpace = THREE.SRGBColorSpace;
	const normalAtlas = new THREE.RenderTarget( VIEWS * cell, K * cell, atlasOpts );
	const box = new THREE.Box3(), dims = [];
	const bakeScene = new THREE.Scene();
	const cam = new THREE.OrthographicCamera();
	const bakeMaterials = ( part ) => {

		const src = part.mat;
		const c = src.colorNode ?? vec3( src.color.r, src.color.g, src.color.b );
		const mask = part.cutout ? vec4( c ).a.greaterThanEqual( 0.5 ) : null;
		const colorM = new THREE.MeshBasicNodeMaterial();
		colorM.colorNode = vec4( vec3( c ), 1 );
		const normalM = new THREE.MeshBasicNodeMaterial();
		normalM.colorNode = vec4( normalWorld.mul( 0.5 ).add( 0.5 ), part.leaf ? 1 : 0 );
		if ( mask ) colorM.maskNode = normalM.maskNode = mask;
		return [ colorM, normalM ];

	};

	const prevTarget = renderer.getRenderTarget(), prevAuto = renderer.autoClear, prevClear = renderer.getClearColor( new THREE.Color() ), prevAlpha = renderer.getClearAlpha();
	renderer.autoClear = false;
	renderer.setClearColor( 0x000000, 0 );
	for ( const rt of [ colorAtlas, normalAtlas ] ) { renderer.setRenderTarget( rt ); renderer.clear(); }
	imp.forEach( ( kind, row ) => {

		const parts = kind.parts.filter( ( p ) => ! p.shadowOnly );
		let r = 0;
		box.makeEmpty();
		const pos = new THREE.Vector3();
		for ( const p of parts ) {

			p.geo.computeBoundingBox(); box.union( p.geo.boundingBox );
			const a = p.geo.attributes.position;
			for ( let i = 0; i < a.count; i ++ ) { pos.fromBufferAttribute( a, i ); r = Math.max( r, Math.hypot( pos.x, pos.z ) ); }

		}

		const y0 = box.min.y, y1 = box.max.y, h = y1 - y0;
		dims.push( [ r * kind.scale, y0 * kind.scale + kind.dy, h * kind.scale, row ] );
		const bakeMeshes = parts.map( ( p ) => { const ms = bakeMaterials( p ); const mesh = new THREE.Mesh( p.geo, ms[ 0 ] ); mesh.userData.ms = ms; bakeScene.add( mesh ); return mesh; } );
		cam.left = - r; cam.right = r; cam.top = h / 2; cam.bottom = - h / 2; cam.near = 0.1; cam.far = 2 * r + 100;
		cam.updateProjectionMatrix();
		for ( let j = 0; j < VIEWS; j ++ ) {

			const a = j * 2 * Math.PI / VIEWS, mid = ( y0 + y1 ) / 2;
			cam.position.set( Math.sin( a ) * ( r + 50 ), mid, Math.cos( a ) * ( r + 50 ) );
			cam.lookAt( 0, mid, 0 );
			cam.updateMatrixWorld();
			for ( const [ rt, which ] of [ [ colorAtlas, 0 ], [ normalAtlas, 1 ] ] ) {

				for ( const m of bakeMeshes ) m.material = m.userData.ms[ which ];
				rt.viewport.set( j * cell, row * cell, cell, cell );
				renderer.setRenderTarget( rt );
				renderer.render( bakeScene, cam );

			}

		}

		for ( const m of bakeMeshes ) { bakeScene.remove( m ); for ( const x of m.userData.ms ) x.dispose(); }

	} );
	for ( const rt of [ colorAtlas, normalAtlas ] ) rt.viewport.set( 0, 0, rt.width, rt.height );
	renderer.setRenderTarget( prevTarget );
	renderer.autoClear = prevAuto;
	renderer.setClearColor( prevClear, prevAlpha );

	// ---- far: the cards, by 1 km tile
	const uRing = uniform( new THREE.Vector2( 1e6, 1e6 ) ); // the player's chunk (indices, as chunkOf)
	const uMinAngle = uniform( 0.0015 ); // a tree's height over its distance below this: not drawn (~1.5 px)
	const uDims = uniformArray( dims.map( ( d ) => new THREE.Vector4( ...d ) ), 'vec4' ); // radius, bottom, height, row
	const quad = new THREE.BufferGeometry();
	quad.setAttribute( 'position', new THREE.Float32BufferAttribute( [ - 0.5, 0, 0, 0.5, 0, 0, - 0.5, 1, 0, 0.5, 1, 0 ], 3 ) );
	quad.setIndex( [ 0, 1, 2, 2, 1, 3 ] );

	const TILE = 1024;
	const tiles = new Map();
	imp.forEach( ( kind, k ) => {

		for ( const t of kind.list ) {

			const key = Math.floor( t.x / TILE ) + ',' + Math.floor( t.z / TILE );
			let a = tiles.get( key );
			if ( ! a ) tiles.set( key, a = [] );
			a.push( [ t, k, kind ] );

		}

	} );

	// the card: one material for every tile (the per-tree data: instanced attributes of each tile's geometry)
	const tp = attribute( 'tpos', 'vec4' ), td = attribute( 'tdata', 'vec4' ), tc = attribute( 'tcol', 'vec3' );
	const T = tp.xyz, s = tp.w, rot = td.x, d = uDims.element( int( td.y ) );
	const toCam = cameraPosition.xz.sub( T.xz );
	const dist = max( length( toCam ), 0.01 );
	const dir = toCam.div( dist );
	const right = vec3( dir.y, 0, dir.x.negate() );
	// hidden: in the near ring (the real tree is there), or too small to see
	const cx = floor( T.x.div( chunk ) ).sub( C0 ), cz = floor( T.z.div( chunk ) ).sub( C0 );
	const inRing = step( max( abs( cx.sub( uRing.x ) ), abs( cz.sub( uRing.y ) ) ), ring + 0.5 );
	const shown = float( 1 ).sub( inRing ).mul( step( uMinAngle, d.z.mul( s ).div( dist ) ) );
	const pos = T.add( right.mul( positionGeometry.x.mul( d.x.mul( 2 ).mul( s ) ).mul( shown ) ) ).add( vec3( 0, d.y.mul( s ).add( positionGeometry.y.mul( d.z ).mul( s ).mul( shown ) ), 0 ) );
	// the baked view nearest the camera's direction, in the tree's own frame
	const c = cos( rot ), sn = sin( rot );
	const lx = c.mul( toCam.x ).sub( sn.mul( toCam.y ) ), lz = sn.mul( toCam.x ).add( c.mul( toCam.y ) );
	const view = mod( round( atan( lx, lz ).div( 2 * Math.PI / VIEWS ) ).add( VIEWS ), VIEWS );
	const auv = vec2( view.add( positionGeometry.x.add( 0.5 ) ).div( VIEWS ), d.w.add( float( 1 ).sub( positionGeometry.y ) ).div( K ) ).toVarying( 'vAtlasUv' ); // (the atlas's rows top-down: row 0 baked at the top, a tree's foot at its cell's bottom)
	const vRot = rot.toVarying( 'vTreeRot' ), vTint = tc.toVarying( 'vTreeTint' );
	const material = new THREE.MeshToonNodeMaterial( { gradientMap } );
	const col = texture( colorAtlas.texture, auv ), nrm = texture( normalAtlas.texture, auv );
	// (the cut keeps its coverage down the mip chain, as the leaf cards')
	const lod = max( log2( max( length( dFdx( auv.mul( cell * VIEWS ) ) ), length( dFdy( auv.mul( cell * VIEWS ) ) ) ) ), 0 );
	material.colorNode = vec4( col.rgb.mul( mix( vec3( 1 ), vTint, nrm.a ) ), col.a.mul( lod.mul( 0.35 ).add( 1 ) ) );
	material.alphaTest = 0.5;
	const nl = nrm.rgb.mul( 2 ).sub( 1 ), rc = cos( vRot ), rs = sin( vRot );
	const nw = vec3( nl.x.mul( rc ).add( nl.z.mul( rs ) ), nl.y, nl.z.mul( rc ).sub( nl.x.mul( rs ) ) );
	material.normalNode = cameraViewMatrix.mul( vec4( nw, 0 ) ).xyz.normalize();
	material.mrtNode = mrt( { normal: vec4( normalView, 1 ) } ); // (no outlines, as the leaf cards)
	material.positionNode = pos;
	if ( rim ) material.emissiveNode = rim( 0.3 );

	const cards = [];
	for ( const [ key, list ] of tiles ) {

		const g = new THREE.InstancedBufferGeometry();
		g.index = quad.index; g.setAttribute( 'position', quad.attributes.position );
		const tpos = new Float32Array( list.length * 4 ), tdata = new Float32Array( list.length * 4 ), tcol = new Float32Array( list.length * 3 );
		let minY = Infinity, maxY = - Infinity;
		list.forEach( ( [ t, k, kind ], i ) => {

			tpos.set( [ t.x, t.y, t.z, t.s * kind.scale ], i * 4 );
			tdata.set( [ t.rot, k, 0, 0 ], i * 4 );
			const leafPart = kind.parts.find( ( p ) => p.colors );
			( leafPart ? ( t.tint ??= tint( leafPart.colors, t.hue ) ) : new THREE.Color( 1, 1, 1 ) ).toArray( tcol, i * 3 );
			minY = Math.min( minY, t.y ); maxY = Math.max( maxY, t.y + 30 );

		} );
		g.setAttribute( 'tpos', new THREE.InstancedBufferAttribute( tpos, 4 ) );
		g.setAttribute( 'tdata', new THREE.InstancedBufferAttribute( tdata, 4 ) );
		g.setAttribute( 'tcol', new THREE.InstancedBufferAttribute( tcol, 3 ) );
		g.instanceCount = list.length;
		const [ tx, tz ] = key.split( ',' ).map( Number );
		g.boundingSphere = new THREE.Sphere( new THREE.Vector3( ( tx + 0.5 ) * TILE, ( minY + maxY ) / 2, ( tz + 0.5 ) * TILE ), Math.hypot( TILE / 2, TILE / 2, ( maxY - minY ) / 2 ) + 30 );
		g.boundingBox = new THREE.Box3( new THREE.Vector3( tx * TILE, minY, tz * TILE ), new THREE.Vector3( ( tx + 1 ) * TILE, maxY, ( tz + 1 ) * TILE ) );
		const mesh = new THREE.Mesh( g, material );
		mesh.receiveShadow = true; mesh.castShadow = false;
		mesh.name = 'impostors';
		scene.add( mesh );
		cards.push( mesh );

	}


	return {
		meshes, cards, colorAtlas, normalAtlas,
		update( pos, fovY = 68, height = 1080 ) {

			const pcx = chunkOf( pos.x ), pcz = chunkOf( pos.z ), key = pcx + ',' + pcz;
			uRing.value.set( pcx, pcz );
			uMinAngle.value = 1.5 * 2 * Math.tan( THREE.MathUtils.degToRad( fovY ) / 2 ) / height;
			if ( key === lastKey ) return;
			lastKey = key;
			center.x = pcx; center.z = pcz;
			fillRing( pcx, pcz );

		}
	};

}
