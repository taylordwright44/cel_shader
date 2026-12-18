// The world: an 8 km procedural landscape (terrain-gen.js) for three's meshlet pipeline. Meadows, forests,
// lakes, mountain ranges with snow, mesa country; an outer ring of coarse terrain out to 24.6 km as the far view.
// Everything is closed, front-side meshes; trees and rocks are InstancedMeshes (per-instance culling and levels of
// detail); the grass (stylized blades coloured by the ground under them) is a ring of chunks around the player.
//
// Loading: the heightfield, ground colours and biome weights are computed in workers (one per core), then the
// terrain tiles and their meshlets (gen-worker.js, meshlet-adopt.js).
//
// returns { scene, sun, time (wind), heightAt( x, z ), deckAt( x, z ) (a bridge's deck, else −∞), colliders, spawn, half, size, update( position ), counts, … }

import * as THREE from 'three/webgpu';
import { MeshToonNodeMaterial } from 'three/webgpu';
import { fract, clamp, mod, normalGeometry, cameraViewMatrix, normalize, mx_noise_vec3, mx_worley_noise_float, reflect, min, varying, mrt, dFdx, dFdy, log2, vec4, Fn, texture, screenUV, length, distance, mx_noise_float, cameraPosition, diffuseColor, uv, positionWorld, uniform, positionLocal, positionGeometry, normalView, normalWorld, positionViewDirection, vec2, vec3, float, sin, cos, smoothstep, mix, max, dot, pow, color, select, abs, inverseSqrt } from 'three/tsl';
import { createNoise3, fbm, mulberry32 } from './lib/noise.js';
import { broadleafTree, coniferTree } from './trees.js';
import { loadPack, needleMask, pineTree } from './pack.js';
import { createRockGeometry } from './lib/rock.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD, HALF, OUTER, OHALF, OCELL, ON, TILE, SEA, SNOW } from './terrain-gen.js';
import { adoptClusters } from './meshlet-adopt.js';
import { createForest } from './forest.js';
import { createMeshlets, ready as meshletsReady } from 'three/addons/utils/MeshletGeometryUtils.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { BASE as here, DECODERS } from './paths.js';

export const SIZE = WORLD;
export { HALF, SEA };

// ------------------------------------------------------------------ toon materials

// two light bands with a soft step (the cel look); the shadow band stays fairly bright: the cool sky fill does the rest
function toonGradient() {

	const n = 16, data = new Uint8Array( n * 4 );
	for ( let i = 0; i < n; i ++ ) {

		const t = i / ( n - 1 ); // dotNL × 0.5 + 0.5
		const v = t < 0.47 ? 0.32 : t < 0.53 ? 0.32 + ( t - 0.47 ) / 0.06 * 0.68 : 1.0;
		data.set( [ v * 255, v * 255, v * 255, 255 ], i * 4 );

	}

	const tex = new THREE.DataTexture( data, n, 1 );
	tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearFilter;
	tex.needsUpdate = true;
	return tex;

}

const GRADIENT = toonGradient();

/** the sun direction (world, toward the sun) for the rim light; set by main.js */
export const sunDirUniform = uniform( new THREE.Vector3( 0.4, 0.6, 0.3 ) );
export const sunColorUniform = uniform( new THREE.Color( 1, 0.92, 0.78 ) );

// terrain shadow over the inner world: the shadow map covers 70 m around the player (and 200 m toward the sun), so a
// slope behind a ridge, or a valley once the sun is behind a range, would stay sunlit. Per texel (8 m): march the
// heightfield toward the light (out over the outer ring), the steepest rise above the ray → a soft shade. Every
// material multiplies its received shadow by it (receivedShadowNode), the rim light too. Outside the inner world: 1.
// Recomputed each time the light has moved ~0.25° (about once a second at the normal time speed), into the older of
// two maps: shading cross-fades from the one before to the newest over the time until the next (uTerrainMix: the
// second map's weight), so the hills' shadows creep rather than jump.
const TSN = 1024;
const terrainShadowRTs = [ 0, 1 ].map( () => new THREE.RenderTarget( TSN, TSN, { type: THREE.HalfFloatType, depthBuffer: false } ) );
const uTerrainMix = uniform( 0 );
const terrainSun = () => {

	const p = positionWorld.xz, uv = p.add( HALF ).div( WORLD );
	const inside = max( abs( p.x ), abs( p.y ) ).lessThan( HALF );
	const s = mix( texture( terrainShadowRTs[ 0 ].texture, uv ).level( 0 ).r, texture( terrainShadowRTs[ 1 ].texture, uv ).level( 0 ).r, uTerrainMix );
	return select( inside, s, float( 1 ) );

};
// clouds: one flat layer CLOUD_ALT up, drifting with the wind high up (24 m/s); how much of the sky they cover is
// cloudCover (0 clear … 0.5 broken … 1 overcast; main.js changes it over time: the weather). cloudField(xz) is the layer's density there
// (noise); main.js paints the sky's clouds from it (where the view ray meets the layer), and every surface that
// receives shadows looks up the same field where its ray TO THE LIGHT meets the layer — so each shadow lies under
// its cloud. (The cloud shadows began as the scrolling cloud texture of the stylized-grass demo,
// github.com/James-Smyth/three-grass-demo.)
export const windTime = uniform( 0 ); // seconds (the wind, the clouds)
export const cloudsOn = uniform( 1 ); // 0: a clear sky
export const cloudCover = uniform( 0.5 );
export const leafLight = uniform( 2.2 );
/** the sky's colours, zenith and horizon (main.js sets them as it paints the sky): what the water reflects */
export const skyZenithUniform = uniform( new THREE.Color( 0x3f86d6 ) );
export const skyHorizonUniform = uniform( new THREE.Color( 0xcfe6f2 ) ); // light through the leaves (0: none)
export const CLOUD_ALT = 1400; // m
export const CLOUD_EDGE = [ 0.16, 0.22 ]; // field values: from open sky to the painted edge of a cloud
export const cloudField = ( xz, detail = float( 1 ) ) => {

	const p = xz.add( vec2( windTime.mul( 22 ), windTime.mul( 9 ) ) );
	return mx_noise_float( vec3( p.div( 1500 ), 0.3 ) ).add( mx_noise_float( vec3( p.div( 520 ), 1.7 ) ).mul( 0.5 ) )
		.add( mx_noise_float( vec3( p.div( 170 ), 4.1 ) ).mul( detail.mul( 0.16 ) ) ).sub( float( 0.6 ).sub( cloudCover.mul( 1.04 ) ) );

};

const cloudShade = () => {

	const L = sunDirUniform, h = max( float( CLOUD_ALT ).sub( positionWorld.y ), 0 );
	const n = cloudField( positionWorld.xz.add( L.xz.mul( h.div( max( L.y, 0.08 ) ) ) ), float( 0.6 ) );
	return float( 1 ).sub( smoothstep( CLOUD_EDGE[ 0 ] - 0.04, CLOUD_EDGE[ 1 ] + 0.06, n ).mul( cloudsOn.mul( 0.6 ) ) );

};

const terrainShadowNode = ( s ) => s.mul( terrainSun() ).mul( cloudShade() );

// the stylized-grass demo's field texture: a mottle of yellow-green highlights and dark blue-green spots ~0.5–3 m
// across, made procedural over a base colour (and the demo shader's contrast ×1.2 and lift)
const fieldColor = ( base, p = positionWorld.xz ) => {

	const m1 = mx_noise_float( vec3( p.mul( 0.55 ), 0.5 ) ), m2 = mx_noise_float( vec3( p.mul( 0.17 ), 2.5 ) );
	let c = base.mul( 1.2 ).add( 0.025 );
	c = mix( c, c.mul( vec3( 1.18, 1.14, 0.55 ) ).add( vec3( 0.05, 0.05, 0 ) ), smoothstep( 0.05, 0.45, m1.add( m2.mul( 0.6 ) ) ).mul( 0.8 ) );
	return mix( c, c.mul( vec3( 0.5, 0.72, 0.78 ) ), smoothstep( - 0.15, - 0.5, m1.mul( 0.5 ).add( m2 ) ).mul( 0.75 ) );

};

// rim light: a bright edge on surfaces seen at a grazing angle, stronger on the sunlit side (the painted-edge look)
const rim = ( strength ) => {

	const nv = max( dot( normalView, positionViewDirection ), 0 );
	const edge = pow( float( 1 ).sub( nv ), 3 );
	const lit = smoothstep( - 0.2, 0.6, dot( normalWorld, sunDirUniform ) );
	return sunColorUniform.mul( edge.mul( lit ).mul( strength ).mul( terrainSun() ) );

};

function toon( { colorNode = null, col = 0xffffff, rimStrength = 0.35 } = {} ) {

	const m = new MeshToonNodeMaterial( { color: col, gradientMap: GRADIENT } );
	if ( colorNode ) m.colorNode = colorNode;
	m.emissiveNode = rim( rimStrength );
	return m;

}

// ------------------------------------------------------------------ geometry helpers

function blob( radius, detail, noise, seed, rough = 0.18 ) {

	return createRockGeometry( radius, detail, ( x, y, z ) => rough * fbm( noise, x * 1.6 + seed, y * 1.6, z * 1.6 - seed, { octaves: 3 } ) + 0.06 * y );

}

const tidy = ( g ) => { g.deleteAttribute( 'uv' ); if ( ! g.index ) g.setIndex( [ ...Array( g.attributes.position.count ).keys() ] ); return g; };

// cacti, 6 kinds (textured): saguaros (2 arms, 1 arm and tall, 3 arms, young with none), a barrel and a prickly
// pear. Ribbed: each column's radius swells on its ribs (the texture's ridges line up: u = ribs around, v keeps the
// texels square, so 2 areoles a rib-width climb each ridge). Pads: flattened spheres, uv flat across them
function ribbed( g, ribs, r, depth = 0.09 ) {

	const p = g.attributes.position, uvA = g.attributes.uv, w = 2 * Math.PI * r / ribs;
	for ( let i = 0; i < p.count; i ++ ) {

		const u = uvA.getX( i ) * ribs, f = 1 + depth * Math.cos( 2 * Math.PI * ( u - 0.5 ) ) - depth / 2;
		p.setXYZ( i, p.getX( i ) * f, p.getY( i ), p.getZ( i ) * f );
		uvA.setXY( i, u, p.getY( i ) / w );

	}

	g.computeVertexNormals();
	return g;

}

function cactusKinds() {

	const RIBS = 12;
	const col = ( r, l, x, y, z, rz = 0, ry = 0 ) => {

		const g = ribbed( new THREE.CapsuleGeometry( r, l, 4, RIBS * 2 ), RIBS, r );
		g.rotateZ( rz ); g.translate( x, y, 0 ); g.rotateY( ry ); g.translate( 0, 0, z );
		return g;

	};
	// an arm: out from the column at height y, toward angle ry, then up
	const arm = ( out, y, ry, reach, up, r = 0.2 ) => { out.push( col( r, reach, 0.18 + reach / 2, y, 0, Math.PI / 2, ry ), col( r, up, 0.18 + reach + r * 0.6, y + up / 2 + r * 0.4, 0, 0, ry ) ); };
	const saguaro = ( h, arms ) => {

		const parts = [ col( 0.32, h, 0, h / 2 + 0.3, 0 ) ];
		for ( const [ y, ry, reach, up ] of arms ) arm( parts, y, ry, reach, up );
		return mergeGeometries( parts );

	};

	const barrel = ribbed( new THREE.SphereGeometry( 0.55, 32, 12 ), 16, 0.55, 0.08 );
	barrel.scale( 1, 0.85, 1 ); barrel.translate( 0, 0.35, 0 );

	const pad = ( x, y, z, rz, ry, s = 1 ) => {

		const g = new THREE.SphereGeometry( 0.34 * s, 14, 10 );
		g.scale( 1, 1.25, 0.24 );
		const p = g.attributes.position, uvA = g.attributes.uv;
		for ( let i = 0; i < p.count; i ++ ) uvA.setXY( i, p.getX( i ) / 0.3, p.getY( i ) / 0.3 );
		g.translate( 0, 0.4 * s, 0 ); g.rotateZ( rz ); g.rotateY( ry ); g.translate( x, y, z );
		return g;

	};
	const pear = mergeGeometries( [ pad( 0, 0, 0, 0, 0 ), pad( 0.18, 0.72, 0, - 0.5, 0.3, 0.85 ), pad( - 0.2, 0.7, 0.03, 0.55, - 0.4, 0.8 ), pad( 0.05, 0.85, 0.05, 0.1, 1.4, 0.75 ), pad( 0.36, 1.3, 0, - 0.35, 0.5, 0.6 ) ] );

	return [
		{ g: saguaro( 3.2, [ [ 1.7, 0, 0.55, 1.0 ], [ 2.3, Math.PI, 0.45, 0.8 ] ] ) },
		{ g: saguaro( 4.2, [ [ 2.4, 2.0, 0.5, 1.3 ] ] ) },
		{ g: saguaro( 3.6, [ [ 1.6, 0.4, 0.6, 1.1 ], [ 2.2, 2.6, 0.45, 0.9 ], [ 2.8, 4.4, 0.4, 0.6 ] ] ) },
		{ g: saguaro( 1.5, [] ) },
		{ g: barrel },
		{ g: pear, pad: true }
	];

}

// a cactus: a column and two arms (capsules)
function cactusGeometry() {

	const parts = [];
	const cap = ( r, l, x, y, z, rz = 0 ) => { const g = new THREE.CapsuleGeometry( r, l, 3, 8 ); g.rotateZ( rz ); g.translate( x, y, z ); return tidy( g ); };
	parts.push( cap( 0.32, 3.2, 0, 1.9, 0 ) );
	parts.push( cap( 0.2, 0.7, 0.55, 1.7, 0, Math.PI / 2 ), cap( 0.2, 1.0, 0.95, 2.3, 0 ) );
	parts.push( cap( 0.18, 0.5, - 0.5, 2.3, 0, Math.PI / 2 ), cap( 0.18, 0.8, - 0.8, 2.75, 0 ) );
	return mergeGeometries( parts );

}

// a patch of grass blades (the stylized-grass demo's blade): per blade bottom-left, bottom-right, middle-right,
// middle-left, tip; three triangles, both windings (front faces only in the meshlet pipeline); normals up (the blades
// shade like the ground under them: the material says so, as the normal attribute holds the blade's root instead,
// (x, 1, z) at all five vertices — the distance thinning collapses a blade onto it. Not uv: the meshlet pipeline can
// bound (and so cull) a deformed position that reads only position and normal; any other attribute and it culls
// nothing). Origin at the patch centre, blades over size × size, heights 0.55–1 m
function bladePatch( rand, size, blades, from = 0, to = blades ) {

	const W = 0.075, pos = [], nrm = [], idx = [];
	for ( let b = 0; b < blades; b ++ ) {

		const cx = ( rand() - 0.5 ) * size, cz = ( rand() - 0.5 ) * size, h = 0.55 + rand() * 0.45;
		const yaw = rand() * Math.PI * 2, bend = rand() * Math.PI * 2;
		const ux = Math.sin( yaw ), uz = - Math.cos( yaw ), tx = Math.sin( bend ) * 0.1, tz = - Math.cos( bend ) * 0.1;
		if ( b < from || b >= to ) continue;
		const o = pos.length / 3;
		pos.push( cx + ux * W / 2, 0, cz + uz * W / 2, cx - ux * W / 2, 0, cz - uz * W / 2 ); // bl, br
		pos.push( cx - ux * W / 4, h / 2, cz - uz * W / 4, cx + ux * W / 4, h / 2, cz + uz * W / 4 ); // tr, tl
		pos.push( cx + tx, h, cz + tz ); // tip
		for ( let k = 0; k < 5; k ++ ) nrm.push( cx, 1, cz );
		idx.push( o, o + 1, o + 2, o + 2, o + 4, o + 3, o + 3, o, o + 2 ); // (the demo's triangles)
		idx.push( o, o + 2, o + 1, o + 2, o + 3, o + 4, o + 3, o + 2, o ); // and their backs

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nrm, 3 ) );
	g.setIndex( idx );
	g.computeBoundingSphere();
	return g;

}

// ------------------------------------------------------------------ generation workers

function workerPool( seed, count ) {

	const idle = [], queue = [], pending = new Map(), workers = [];
	let nextId = 0;
	const pump = () => {

		while ( idle.length && queue.length ) {

			const w = idle.pop(), job = queue.shift(), id = nextId ++;
			pending.set( id, { job, w } );
			w.postMessage( { ...job.msg, id }, job.transfer ?? [] );

		}

	};

	const ready = Promise.all( [ ...Array( count ) ].map( () => new Promise( ( res, rej ) => {

		const w = new Worker( new URL( './gen-worker.js', import.meta.url ), { type: 'module' } );
		workers.push( w );
		w.onerror = ( e ) => rej( new Error( 'generation worker: ' + ( e.message ?? e ) ) );
		w.onmessage = ( e ) => {

			if ( e.data.type === 'ready' ) { idle.push( w ); res(); pump(); return; }
			const p = pending.get( e.data.id );
			pending.delete( e.data.id );
			idle.push( p.w );
			p.job.res( e.data );
			pump();

		};

		w.postMessage( { type: 'init', seed } );

	} ) ) );

	return {
		ready,
		run: ( msg, transfer ) => new Promise( ( res ) => { queue.push( { msg, transfer, res } ); pump(); } ),
		close: () => workers.forEach( ( w ) => w.terminate() )
	};

}

// a grid's heights, colours (RGBA8, sRGB) and biome weights (dry, tree, grass, rocky), in bands of rows
async function computeGrid( pool, { x0, z0, spacing, cols }, progress ) {

	const h = new Float32Array( cols * cols ), rgba = new Uint8Array( cols * cols * 4 ), bio = new Uint8Array( cols * cols * 4 );
	const jobs = [];
	let done = 0;
	for ( let j0 = 0; j0 < cols; j0 += 24 ) {

		const j1 = Math.min( cols - 1, j0 + 23 );
		jobs.push( pool.run( { type: 'band', x0, z0, spacing, cols, j0, j1 } ).then( ( r ) => {

			h.set( r.h, j0 * cols ); rgba.set( r.rgba, j0 * cols * 4 ); bio.set( r.bio, j0 * cols * 4 );
			progress( ++ done / Math.ceil( cols / 24 ) );

		} ) );

	}

	await Promise.all( jobs );
	return { h, rgba, bio, cols, x0, z0, spacing };

}

// ------------------------------------------------------------------ the world

// textures (textures, KTX2: Basis-compressed, transcoded to the GPU's own format — BC on desktops). CC0
// photos from ambientCG, stylized for the cel look by textures/stylize.py: bark, rock and sand are
// grayscale detail maps (mean ½: × 2 is a multiplier around 1, so far away, where the mips average, they vanish);
// the leaf atlas is 4 leaf clumps with alpha
// (served from paths.js's BASE: the dev server's root, or a build's folder)

async function loadTextures( renderer ) {

	const loader = new KTX2Loader().setTranscoderPath( DECODERS + 'basis/' ).detectSupport( renderer );
	const get = async ( name ) => {

		const t = await loader.loadAsync( here + 'textures/' + name + '.ktx2' );
		t.wrapS = t.wrapT = THREE.RepeatWrapping;
		t.anisotropy = 8;
		return t;

	};

	const names = [ 'bark', 'rock', 'sand', 'foliage', 'cactus', 'sg-leaf', 'sg-birchleaf', 'sg-bushleaf', 'sg-flowers', 'sg-bark', 'sg-birch', 'sg-lantern', 'sg-bridge' ];
	const list = await Promise.all( names.map( get ) );
	loader.dispose();
	const t = Object.fromEntries( names.map( ( n, i ) => [ n.replace( /-(\w)/, ( _, c ) => c.toUpperCase() ), list[ i ] ] ) ); // sg-leaf → sgLeaf
	for ( const k of [ 'sgLeaf', 'sgBirchleaf', 'sgBushleaf', 'sgFlowers' ] ) t[ k ].wrapS = t[ k ].wrapT = THREE.ClampToEdgeWrapping;
	return t;

}

// a detail map as a multiplier around 1 (strength 0: none)
const detailMul = ( t, strength ) => mix( float( 1 ), t.r.mul( 2 ), strength );
const detailMulF = ( v, strength ) => mix( float( 1 ), v.mul( 2 ), strength );
// a detail map without a visible repeat: the map at its scale and again turned 53° at 2.4 × the size, mixed by a
// mask (low-frequency, from the caller); the mix re-stretched to the maps' contrast (two averaged maps are flatter)
const untiled = ( tex, uvn, w ) => {

	const r = vec2( uvn.x.mul( 0.6 ).sub( uvn.y.mul( 0.8 ) ), uvn.x.mul( 0.8 ).add( uvn.y.mul( 0.6 ) ) ).mul( 0.41 ).add( 0.37 );
	const v = mix( texture( tex, uvn ).r, texture( tex, r ).r, w );
	return v.sub( 0.5 ).mul( inverseSqrt( w.mul( w ).add( float( 1 ).sub( w ).pow( 2 ) ) ) ).add( 0.5 );

};
const triplanarUntiled = ( tex, p, n, scale, w ) => {

	const a = pow( abs( n ), vec3( 4 ) ), ws = a.div( a.x.add( a.y ).add( a.z ) );
	return untiled( tex, p.zy.mul( scale ), w ).mul( ws.x ).add( untiled( tex, p.xz.mul( scale ), w ).mul( ws.y ) ).add( untiled( tex, p.xy.mul( scale ), w ).mul( ws.z ) );

};
// projected from the three axes, blended by the normal (cliffs, boulders: no uv, no stretching)
const triplanar = ( tex, p, n, scale ) => {

	const w = pow( abs( n ), vec3( 4 ) ), ws = w.div( w.x.add( w.y ).add( w.z ) );
	return texture( tex, p.zy.mul( scale ) ).mul( ws.x ).add( texture( tex, p.xz.mul( scale ) ).mul( ws.y ) ).add( texture( tex, p.xy.mul( scale ) ).mul( ws.z ) );

};

export async function createWorld( { seed = 7, cell = 4, keepOut = [], pipeline = null, renderer = null, grassLevel = 'full', grassWind = true, grassThin = null, treeRing = 3, impostors = true, bushShadows = true, canopyGrass = 0.45, viewHeight = 1080, onProgress = () => {} } = {} ) {

	// (never waits more than 20 s: a transcoder that fails to start leaves the loader's promise pending — the world
	// then comes untextured)
	const texturesLoading = renderer ? Promise.race( [
		loadTextures( renderer ),
		new Promise( ( _, no ) => setTimeout( () => no( new Error( 'timed out' ) ), 20000 ) )
	] ).catch( ( e ) => { console.warn( 'forest: textures not loaded —', e.message ); return null; } ) : Promise.resolve( null );

	const t0 = performance.now();
	const N = Math.round( WORLD / cell ), V = N + 1, OV = ON + 1;
	if ( N % TILE !== 0 ) throw new Error( `cell ${ cell }: ${ WORLD } / cell must be a multiple of ${ TILE }` );
	const pool = workerPool( seed, Math.max( 2, Math.min( 12, ( navigator.hardwareConcurrency || 4 ) - 1 ) ) );
	await pool.ready;
	const say = ( s, f ) => onProgress( s, f ); // (f: 0 … 1 of the whole world)

	const fine = await computeGrid( pool, { x0: - HALF, z0: - HALF, spacing: cell, cols: V }, ( f ) => say( 'shaping the terrain', f * 0.4 ) );
	const coarse = await computeGrid( pool, { x0: - OHALF, z0: - OHALF, spacing: OCELL, cols: OV }, ( f ) => say( 'shaping the far lands', 0.4 + f * 0.15 ) );
	const tGrid = performance.now() - t0;

	// ---- queries (CPU): heights as the tiles triangulate them (inner), bilinear (outer); biome weights, nearest
	const heightAt = ( x, z ) => {

		if ( Math.abs( x ) < HALF && Math.abs( z ) < HALF ) {

			const fx = ( x + HALF ) / cell, fz = ( z + HALF ) / cell;
			const i = Math.min( N - 1, Math.floor( fx ) ), j = Math.min( N - 1, Math.floor( fz ) ), u = fx - i, w = fz - j;
			const H = fine.h, k = j * V + i;
			const h00 = H[ k ], h10 = H[ k + 1 ], h01 = H[ k + V ], h11 = H[ k + V + 1 ];
			return w >= u ? h00 + ( h11 - h01 ) * u + ( h01 - h00 ) * w : h00 + ( h10 - h00 ) * u + ( h11 - h10 ) * w;

		}

		const fx = THREE.MathUtils.clamp( ( x + OHALF ) / OCELL, 0, ON - 1e-3 ), fz = THREE.MathUtils.clamp( ( z + OHALF ) / OCELL, 0, ON - 1e-3 );
		const i = Math.floor( fx ), j = Math.floor( fz ), u = fx - i, w = fz - j, H = coarse.h, k = j * OV + i;
		return ( H[ k ] * ( 1 - u ) + H[ k + 1 ] * u ) * ( 1 - w ) + ( H[ k + OV ] * ( 1 - u ) + H[ k + OV + 1 ] * u ) * w;

	};

	const bioAt = ( x, z, c ) => {

		const i = Math.round( ( x + HALF ) / cell ), j = Math.round( ( z + HALF ) / cell );
		if ( i < 0 || j < 0 || i > N || j > N ) return 0;
		return fine.bio[ ( j * V + i ) * 4 + c ] / 255;

	};

	const kept = ( x, z, d ) => ! keepOut.some( ( [ x0, z0, x1, z1 ] ) => x > x0 - d && x < x1 + d && z > z0 - d && z < z1 + d );

	// ---- GPU textures: heights (terrain shadow, water depth), ground colours
	const dataTex = ( data, size, format, type, srgb ) => {

		const t = new THREE.DataTexture( data, size, size, format, type );
		t.minFilter = t.magFilter = THREE.LinearFilter; // (float32-filterable: requested by lib/device.js)
		if ( srgb ) t.colorSpace = THREE.SRGBColorSpace;
		t.needsUpdate = true;
		return t;

	};

	const fineH = dataTex( fine.h, V, THREE.RedFormat, THREE.FloatType ), coarseH = dataTex( coarse.h, OV, THREE.RedFormat, THREE.FloatType );
	const fineC = dataTex( fine.rgba, V, THREE.RGBAFormat, THREE.UnsignedByteType, true ), coarseC = dataTex( coarse.rgba, OV, THREE.RGBAFormat, THREE.UnsignedByteType, true );
	// texel centres sit on the grid vertices
	const uvFine = ( p ) => p.add( HALF ).div( cell ).add( 0.5 ).div( V ), uvCoarse = ( p ) => p.add( OHALF ).div( OCELL ).add( 0.5 ).div( OV );
	const hAt = ( p ) => select( max( abs( p.x ), abs( p.y ) ).lessThan( HALF - cell ), texture( fineH, uvFine( p ) ).level( 0 ).r, texture( coarseH, uvCoarse( p ) ).level( 0 ).r );

	const rand = mulberry32( seed );
	const scene = new THREE.Scene();
	const time = windTime;

	// ---- terrain tiles
	const snowNode = ( c ) => {

		const wob = sin( positionWorld.x.mul( 0.013 ) ).mul( cos( positionWorld.z.mul( 0.011 ) ) ).mul( 28 ).add( sin( positionWorld.x.mul( 0.071 ).add( positionWorld.z.mul( 0.05 ) ) ).mul( 7 ) );
		const snow = smoothstep( SNOW - 8, SNOW + 8, positionWorld.y.add( wob ) ).mul( smoothstep( 0.45, 0.7, normalWorld.y ) );
		return mix( c, color( 0xf2f6fa ), snow );

	};

	// the field colour on the ground too (where it is green): from afar, where the pipeline thins the blades away, the
	// ground shows the same paint
	const groundC = texture( fineC, uvFine( positionWorld.xz ) ).rgb;
	const green = smoothstep( 0.0, 0.12, groundC.g.sub( max( groundC.r, groundC.b ) ) );
	const tex = await texturesLoading;
	// the asset pack's models (pack.js): without them (or without the textures) the procedural trees
	const pack = tex ? await Promise.race( [ loadPack( here ), new Promise( ( _, no ) => setTimeout( () => no( new Error( 'timed out' ) ), 20000 ) ) ] )
		.catch( ( e ) => { console.warn( 'forest: asset pack not loaded —', e.message ); return null; } ) : null;
	// detail textures on the ground: sand ripples (beaches, dry flats), rock from three sides (cliffs, mountain
	// ground), weighted by the colour map's alpha (> ½ sand, < ½ rock: terrain-gen.js biome)
	const surface = ( a ) => {

		if ( ! tex ) return float( 1 );
		const sandW = max( a.mul( 2 ).sub( 1 ), 0 ), rockW = max( float( 1 ).sub( a.mul( 2 ) ), 0 );
		// the mix of the two scales: patches ~150–400 m across (the rock map itself, 2 km a repeat), more of the big
		// scale with distance — far off the 14 m repeat would show most
		const dist = length( cameraPosition.sub( positionWorld ) );
		const w = max( smoothstep( 0.3, 0.7, texture( tex.rock, positionWorld.xz.div( 2000 ).add( 0.31 ) ).r ), smoothstep( 120, 600, dist ) ).mul( 0.85 );
		const sandD = detailMulF( untiled( tex.sand, positionWorld.xz.div( 12 ), w ), sandW.mul( 0.55 ) );
		const rockD = detailMulF( triplanarUntiled( tex.rock, positionWorld, normalWorld, 1 / 14, w ), rockW.mul( 1.0 ) );
		return sandD.mul( rockD );

	};

	const innerMat = toon( { colorNode: snowNode( mix( groundC, fieldColor( groundC ).mul( 0.92 ), green ).mul( surface( texture( fineC, uvFine( positionWorld.xz ) ).a ) ) ), rimStrength: 0.1 } );
	const outerMat = toon( { colorNode: snowNode( texture( coarseC, uvCoarse( positionWorld.xz ) ).rgb.mul( surface( texture( coarseC, uvCoarse( positionWorld.xz ) ).a ) ) ), rimStrength: 0.1 } );
	const sub = ( g, i0, j0, n ) => { // ( n + 3 )² heights around vertex ( i0, j0 ), clamped at the grid's edges

		const S = n + 3, out = new Float32Array( S * S ), c = g.cols;
		for ( let j = 0; j < S; j ++ ) for ( let i = 0; i < S; i ++ ) {

			const gi = Math.min( c - 1, Math.max( 0, i0 + i - 1 ) ), gj = Math.min( c - 1, Math.max( 0, j0 + j - 1 ) );
			out[ j * S + i ] = g.h[ gj * c + gi ];

		}

		return out;

	};

	const tileJobs = [];
	const addTile = ( g, ti, tj, mat, skirt ) => {

		const n = TILE, s = g.spacing;
		const hs = sub( g, ti * n, tj * n, n );
		tileJobs.push( pool.run( { type: 'tile', n, spacing: s, hs, skirt }, [ hs.buffer ] ).then( ( r ) => {

			const geo = new THREE.BufferGeometry();
			geo.setAttribute( 'position', new THREE.BufferAttribute( r.P, 3 ) );
			geo.setAttribute( 'normal', new THREE.BufferAttribute( r.N, 3 ) );
			geo.setIndex( new THREE.BufferAttribute( r.I, 1 ) );
			geo.computeBoundingSphere(); geo.computeBoundingBox();
			if ( pipeline?.isMeshletDrawingPipeline ) adoptClusters( pipeline, geo, r.raw );
			const mesh = new THREE.Mesh( geo, mat );
			mesh.position.set( g.x0 + ( ti + 0.5 ) * n * s, 0, g.z0 + ( tj + 0.5 ) * n * s );
			mesh.receiveShadow = true;
			mesh.castShadow = false; // (only tiles near the player: update())
			mesh.matrixAutoUpdate = false; mesh.updateMatrix();
			if ( g === fine ) innerTiles.push( mesh );
			scene.add( mesh );
			terrainTris += r.I.length / 3;
			if ( ++ tilesDone % 64 === 0 ) say( 'building the ground', 0.55 + 0.45 * tilesDone / tileTotal );

		} ) );

	};

	let terrainTris = 0, tilesDone = 0;
	const innerTiles = [];
	const TI = N / TILE, TO = ON / TILE, inner0 = ( OHALF - HALF ) / ( OCELL * TILE ), inner1 = inner0 + WORLD / ( OCELL * TILE );
	// near the spawn first: those are the ones seen at once
	const order = [];
	for ( let tj = 0; tj < TI; tj ++ ) for ( let ti = 0; ti < TI; ti ++ ) order.push( [ ti, tj, Math.hypot( ti - TI / 2, tj - TI / 2 ) ] );
	order.sort( ( a, b ) => a[ 2 ] - b[ 2 ] );
	for ( const [ ti, tj ] of order ) addTile( fine, ti, tj, innerMat, 16 );
	for ( let tj = 0; tj < TO; tj ++ ) for ( let ti = 0; ti < TO; ti ++ ) if ( ! ( ti >= inner0 && ti < inner1 && tj >= inner0 && tj < inner1 ) ) addTile( coarse, ti, tj, outerMat, 80 );
	const tileTotal = tileJobs.length;
	await Promise.all( tileJobs );
	pool.close();
	const tTiles = performance.now() - t0 - tGrid;

	// ---- water (after Breath of the Wild's): one plane at the sea level, over everything.
	// - ripples: two scrolling noise layers tilt the normal (fading out with distance, where they'd only shimmer)
	// - colour by depth (the heightfield under it): clear turquoise → blue → deep blue; through the shallows the
	//   lakebed — the ground's colour map, read where the ripples bend the view — darkening with depth (red first)
	//   and lit by soft caustics. No transparency: no sorting, no second pass
	// - the sky reflected by Fresnel (main.js's zenith and horizon colours), crisp cel glints of the sun (a hard
	//   core and a soft halo), shaded by the hills and the clouds
	// - foam: a line at the edge, and broken bands washing in toward the shore
	const waterGeo = new THREE.PlaneGeometry( OUTER, OUTER, 48, 48 );
	waterGeo.rotateX( - Math.PI / 2 );
	tidy( waterGeo );
	const wxz = positionWorld.xz, wt = windTime;
	const depth = max( float( SEA ).sub( hAt( wxz ) ), 0 );
	const wDist = length( cameraPosition.sub( positionWorld ) );
	const rip = mx_noise_vec3( vec3( wxz.mul( 0.16 ).add( vec2( wt.mul( 0.05 ), wt.mul( 0.03 ) ) ), wt.mul( 0.1 ) ) ).xy.mul( 0.6 )
		.add( mx_noise_vec3( vec3( wxz.mul( 0.5 ).sub( vec2( wt.mul( 0.08 ), wt.mul( - 0.05 ) ) ), wt.mul( 0.22 ).add( 3 ) ) ).xy.mul( 0.35 ) );
	const ripAmt = float( 0.32 ).mul( float( 1 ).sub( smoothstep( 40, 450, wDist ) ) );
	const wN = normalize( vec3( rip.x.mul( ripAmt ), 1, rip.y.mul( ripAmt ) ) );
	const wV = normalize( cameraPosition.sub( positionWorld ) );
	const wR = reflect( wV.negate(), wN );
	const fres = min( float( 0.03 ).add( pow( float( 1 ).sub( max( dot( wN, wV ), 0 ) ), 5 ).mul( 0.97 ) ), 0.85 );
	const skyRef = mix( skyHorizonUniform, skyZenithUniform, pow( max( wR.y, 0 ), 0.5 ) );
	// the lakebed through the water
	const bp = wxz.add( wN.xz.mul( min( depth, 3 ).mul( 1.2 ) ) );
	const bedC = select( max( abs( bp.x ), abs( bp.y ) ).lessThan( HALF - cell ), texture( fineC, uvFine( bp ) ).rgb, texture( coarseC, uvCoarse( bp ) ).rgb );
	const lit = terrainSun().mul( cloudShade() );
	const caustic = smoothstep( 0.42, 0.75, mx_worley_noise_float( vec3( bp.mul( 0.5 ), wt.mul( 0.4 ) ) ) ).mul( 0.55 ).mul( lit ).mul( float( 1 ).sub( smoothstep( 0.5, 3, depth ) ) );
	const bed = bedC.mul( caustic.add( 0.85 ) ).mul( vec3( - 0.65, - 0.2, - 0.12 ).mul( depth ).exp() );
	const body = mix( mix( color( 0x5fd8c6 ), color( 0x2a86b4 ), smoothstep( 0.6, 6, depth ) ), color( 0x1b4f86 ), smoothstep( 6, 30, depth ) );
	const clear = depth.mul( - 0.75 ).exp().mul( 0.9 );
	// foam
	const fNoise = mx_noise_vec3( vec3( wxz.mul( 0.7 ), wt.mul( 0.15 ) ) ).x;
	const bands = smoothstep( 0.72, 0.9, sin( depth.mul( 8 ).sub( wt.mul( 1.7 ) ).add( fNoise.mul( 3 ) ) ) ).mul( float( 1 ).sub( smoothstep( 0.25, 1.2, depth ) ) ).mul( smoothstep( - 0.2, 0.25, fNoise ) );
	const foam = max( float( 1 ).sub( smoothstep( 0.04, 0.14, depth ) ), bands.mul( 0.85 ) ).mul( float( 1 ).sub( smoothstep( 200, 800, wDist ) ) );
	const waterM = toon( { colorNode: mix( mix( body, bed, clear ).mul( float( 1 ).sub( fres ) ), color( 0xf2fbff ), foam ), rimStrength: 0.0 } );
	const sd = max( dot( wR, sunDirUniform ), 0 );
	const glint = smoothstep( 0.9965, 0.998, sd ).mul( 2.2 ).add( pow( sd, 90 ).mul( 0.3 ) );
	waterM.emissiveNode = skyRef.mul( fres ).add( sunColorUniform.mul( glint ).mul( lit ) ).mul( float( 1 ).sub( foam ) );
	const water = new THREE.Mesh( waterGeo, waterM );
	water.position.y = SEA;
	water.receiveShadow = true;
	scene.add( water );

	// lights: warm sun (shadow map), cool sky fill (the shadow band reads blue-green)
	const sun = new THREE.DirectionalLight( 0xfff0d8, 3.2 );
	sun.castShadow = true;
	sun.shadow.mapSize.set( 4096, 4096 );
	const sc = sun.shadow.camera;
	sc.left = - 70; sc.right = 70; sc.top = 70; sc.bottom = - 70; sc.near = 1; sc.far = 400;
	sun.shadow.bias = - 0.0008;
	sun.shadow.normalBias = 0.12;
	sc.layers.enable( 1 ); // layer 1: shadow casters only (the cameras see layer 0)
	scene.add( sun, sun.target );
	scene.add( new THREE.HemisphereLight( 0xa8cff5, 0x58704a, 1.35 ) );

	// ---- trees, cacti, rocks: jittered grids over the inner world, thinned by the biome weights
	const noise = createNoise3( seed + 17 );
	const colliders = [];
	const broad = [], conifer = [], cacti = [], bushes = [];
	const TS = 7;
	for ( let gz = - HALF + 4; gz < HALF - 4; gz += TS ) for ( let gx = - HALF + 4; gx < HALF - 4; gx += TS ) {

		const x = gx + ( rand() - 0.5 ) * TS * 0.9, z = gz + ( rand() - 0.5 ) * TS * 0.9, r = rand(), r2 = rand();
		const tree = bioAt( x, z, 1 ), dry = bioAt( x, z, 0 );
		if ( Math.hypot( x, z - 6 ) < 26 || ! kept( x, z, 4 ) ) continue;
		if ( r < tree * 0.92 ) {

			const y = heightAt( x, z );
			const coniferP = THREE.MathUtils.smoothstep( y, 70, 200 ) * 0.9 + ( noise( x / 260, 1.1, z / 260 ) > 0.15 ? 0.45 : 0.05 );
			const s = 0.75 + rand() * 0.6;
			( r2 < coniferP ? conifer : broad ).push( { x, y, z, s, rot: rand() * Math.PI * 2, hue: rand() } );
			colliders.push( [ x, z, 0.45 * s ] );

		} else if ( pack && dry < 0.4 && r < tree * 1.12 + 0.03 * bioAt( x, z, 2 ) ) {

			// bushes (the pack's): along the forests' edges and under them, a few out in the meadows
			const y = heightAt( x, z );
			if ( y < SEA + 1.5 ) continue;
			const kind = r2 < 0.55 ? 0 : 1, s = 0.75 + rand() * 0.55;
			bushes.push( { x, y, z, s, rot: rand() * Math.PI * 2, hue: rand(), kind } );
			if ( kind === 0 ) colliders.push( [ x, z, 0.9 * s ] );

		} else if ( dry > 0.5 && r > 1 - dry * 0.035 ) {

			const y = heightAt( x, z );
			if ( y < SEA + 2 ) continue;
			const s = 0.7 + rand() * 0.7;
			cacti.push( { x, y, z, s, rot: rand() * Math.PI * 2, hue: rand() } );
			colliders.push( [ x, z, 0.4 * s ] );

		}

	}

	// ---- the pack's props: stone lanterns now and then in the meadows near the forests (sometimes a pair), and
	// bridges over the narrowest water — a lake's neck (water on both sides of the crossing), up to 90 m, between banks of about one height: a row of the
	// pack's arch, each ~10–13 m (an arcade, as old stone bridges), set ~2 m into the banks
	const q = new THREE.Quaternion(), qx = new THREE.Quaternion(), v = new THREE.Vector3(), up = new THREE.Vector3( 0, 1, 0 ), xAxis = new THREE.Vector3( 1, 0, 0 );
	const lanterns = [], bridges = [];
	// what can be walked on above the ground: the bridges' decks and their ramps, each a strip — its middle, the
	// horizontal direction along it, half its length, the height at the middle and the rise per metre along it, the
	// half-width (and inside the kerbs, and the kerbs' height)
	const decks = [];
	const deckAt = ( x, z, margin = 0 ) => {

		let best = - Infinity;
		for ( const d of decks ) {

			const ox = x - d.x, oz = z - d.z;
			if ( Math.abs( ox ) > d.reach + margin || Math.abs( oz ) > d.reach + margin ) continue;
			const s = ox * d.dx + oz * d.dz, w = Math.abs( oz * d.dx - ox * d.dz );
			if ( Math.abs( s ) > d.hl + margin || w > d.hw + margin ) continue;
			best = Math.max( best, d.y + d.k * Math.max( - d.hl, Math.min( d.hl, s ) ) + ( w > d.hwIn ? d.rim : 0 ) );

		}
		return best;

	};
	if ( pack ) {

		const lr = mulberry32( seed + 501 );
		const flat = ( x, z, d ) => Math.abs( heightAt( x + d, z ) - heightAt( x - d, z ) ) + Math.abs( heightAt( x, z + d ) - heightAt( x, z - d ) );
		for ( let gz = - HALF + 40; gz < HALF - 40; gz += 56 ) for ( let gx = - HALF + 40; gx < HALF - 40; gx += 56 ) {

			const x = gx + ( lr() - 0.5 ) * 40, z = gz + ( lr() - 0.5 ) * 40, tr = bioAt( x, z, 1 ), gr = bioAt( x, z, 2 );
			if ( lr() > 0.07 * gr * ( tr > 0.12 && tr < 0.7 ? 1.6 : 0.3 ) ) continue;
			const y = heightAt( x, z );
			if ( y < SEA + 2 || flat( x, z, 1 ) > 0.5 || ! kept( x, z, 3 ) || Math.hypot( x, z - 6 ) < 20 ) continue;
			const rot = lr() * Math.PI * 2;
			lanterns.push( { x, y, z, s: 0.9 + lr() * 0.25, rot } );
			colliders.push( [ x, z, 0.5 ] );
			if ( lr() < 0.4 ) {

				const x2 = x + Math.cos( rot ) * 3.2, z2 = z + Math.sin( rot ) * 3.2;
				if ( flat( x2, z2, 1 ) < 0.5 ) { lanterns.push( { x: x2, y: heightAt( x2, z2 ), z: z2, s: 0.9 + lr() * 0.25, rot: rot + 0.3 } ); colliders.push( [ x2, z2, 0.5 ] ); }

			}

		}

		const br = mulberry32( seed + 733 );
		for ( let gz = - HALF + 30; gz < HALF - 30; gz += 36 ) for ( let gx = - HALF + 30; gx < HALF - 30; gx += 36 ) {

			const x = gx + ( br() - 0.5 ) * 30, z = gz + ( br() - 0.5 ) * 30;
			if ( heightAt( x, z ) > SEA - 0.4 || ! kept( x, z, 10 ) ) continue;
			let best = null;
			for ( let k = 0; k < 8; k ++ ) {

				const a = k / 8 * Math.PI, dx = Math.cos( a ), dz = Math.sin( a );
				const bank = ( sg ) => { for ( let t = 0.5; t < 55; t += 0.5 ) { const h = heightAt( x + dx * t * sg, z + dz * t * sg ); if ( h > SEA + 0.35 ) return [ t, h ]; } return null; };
				const b1 = bank( 1 ), b2 = bank( - 1 );
				if ( ! b1 || ! b2 ) continue;
				const span = b1[ 0 ] + b2[ 0 ];
				if ( span < 6 || span > 90 || Math.abs( b1[ 1 ] - b2[ 1 ] ) > 3 ) continue;
				// a neck, not a shoreline or an inlet's tip: water on both sides across the crossing, land on past both banks
				const px = - dz, pz = dx, w = Math.max( 14, span * 0.6 );
				if ( heightAt( x + px * w, z + pz * w ) > SEA - 0.2 || heightAt( x - px * w, z - pz * w ) > SEA - 0.2 ) continue;
				if ( heightAt( x + dx * ( b1[ 0 ] + 8 ), z + dz * ( b1[ 0 ] + 8 ) ) < SEA + 0.3 || heightAt( x - dx * ( b2[ 0 ] + 8 ), z - dz * ( b2[ 0 ] + 8 ) ) < SEA + 0.3 ) continue;
				if ( ! best || span < best.span ) best = { span, a, mid: ( b1[ 0 ] - b2[ 0 ] ) / 2, y: Math.min( b1[ 1 ], b2[ 1 ] ) };

			}

			if ( ! best || bridges.some( ( b ) => Math.hypot( b.x - x, b.z - z ) < 400 ) ) continue;
			const bx = x + Math.cos( best.a ) * best.mid, bz = z + Math.sin( best.a ) * best.mid;
			const total = best.span + 4, n = Math.max( 1, Math.round( total / ( pack.bridgeSpan * 1.25 ) ) ), len = total / n / pack.bridgeSpan, hs = 1.3;
			const dx = Math.cos( best.a ), dz = Math.sin( best.a ), rot = Math.PI / 2 - best.a, bd = pack.bridgeDeck;
			const yb = best.y - 2.2 * hs, D = yb + bd.y * hs, L = pack.bridgeSpan * len;
			const strip = { dx, dz, hw: bd.hw * hs, hwIn: bd.hwIn * hs, rim: bd.rim * hs };
			for ( let k = 0; k < n; k ++ ) {

				const o = ( k + 0.5 ) * total / n - total / 2;
				bridges.push( { x: bx + dx * o, y: yb, z: bz + dz * o, len, hs, rot, pitch: 0 } );

			}
			decks.push( { ...strip, x: bx, z: bz, hl: total / 2, y: D, k: 0 } );
			// a ramp down to the ground at each end (the deck stands ~2 m above the banks, for the arches): one more
			// arch, tilted (≤ 30°) from the deck's end to the ground a span on, its far end in the ground
			for ( const sg of [ 1, - 1 ] ) {

				const ex = bx + dx * sg * total / 2, ez = bz + dz * sg * total / 2;
				let th = 0;
				for ( let it = 0; it < 4; it ++ ) {

					const lh = L * Math.cos( th ), g = heightAt( ex + dx * sg * lh, ez + dz * sg * lh );
					th = Math.asin( Math.min( 0.5, Math.max( 0, D - g - 0.1 ) / L ) );

				}
				if ( th < 0.02 ) continue;
				const lh = L * Math.cos( th ), cx = ex + dx * sg * lh / 2, cz = ez + dz * sg * lh / 2, cy = D - L * Math.sin( th ) / 2;
				q.setFromAxisAngle( up, rot ).multiply( qx.setFromAxisAngle( xAxis, sg * th ) );
				v.set( bd.x * hs, bd.y * hs, bd.z * len ).applyQuaternion( q );
				bridges.push( { x: cx - v.x, y: cy - v.y, z: cz - v.z, len, hs, rot, pitch: sg * th } );
				decks.push( { ...strip, x: cx, z: cz, hl: lh / 2, y: cy, k: - sg * Math.tan( th ) } );

			}

		}

	}

	// nothing grows or stands on a bridge or its ramps (the trees and bushes were placed first)
	if ( decks.length ) {

		const prune = ( a, x, z ) => { let j = 0; for ( const t of a ) if ( deckAt( x( t ), z( t ), 1.5 ) === - Infinity ) a[ j ++ ] = t; a.length = j; };
		for ( const a of [ broad, conifer, bushes, cacti, lanterns ] ) prune( a, ( t ) => t.x, ( t ) => t.z );
		prune( colliders, ( c ) => c[ 0 ], ( c ) => c[ 1 ] );

	}

	// trees: 4 broadleaf and 2 conifer shapes (trees.js), each a wood and a crown mesh, instanced
	const broadKinds = pack ? [] : [ 0, 1, 2, 3 ].map( ( k ) => broadleafTree( mulberry32( 100 + k * 7 ) ) );
	const coniferKinds = [ 0, 1 ].map( ( k ) => coniferTree( mulberry32( 77 + k * 5 ) ) );
	const barkM = tex ? toon( { colorNode: texture( tex.sgBark, uv().mul( vec2( 1, 2 ) ) ).rgb.mul( 0.9 ), rimStrength: 0.2 } ) : toon( { col: 0x6b4a32, rimStrength: 0.2 } );
	// foliage: toon over the instance's green; darker low in the crown and lighter on top (the painted crown), a
	// little noise, the foliage tile faintly from three sides (leaves, or needles); light THROUGH the leaves —
	// looking toward the sun, a crown's edges (where its normal turns from the eye) glow yellow-green, less under the
	// hills' or a cloud's shadow; a slow sway, more up high
	const leafNoise = mx_noise_float( positionWorld.mul( 0.9 ) );
	const crownMaterial = ( { low, high, needles = false } ) => {

		const shade = mix( float( needles ? 0.78 : 0.7 ), float( 1.1 ), smoothstep( low, high, positionGeometry.y ) );
		let colorNode = color( 0xffffff ).mul( shade ).mul( leafNoise.mul( 0.1 ).add( 1 ) );
		if ( tex ) colorNode = colorNode.mul( detailMulF( triplanar( tex.foliage, positionWorld, normalWorld, 1 / 3 )[ needles ? 'g' : 'r' ], 0.35 ) );
		const m = toon( { colorNode, rimStrength: needles ? 0.2 : 0.35 } );
		const V = cameraPosition.sub( positionWorld ).normalize();
		const back = pow( max( dot( V.negate(), sunDirUniform ), 0 ), 2.5 );
		const thin = pow( float( 1 ).sub( abs( dot( normalWorld, V ) ) ), 1.6 ).mul( 0.92 ).add( 0.08 ).mul( smoothstep( - 0.3, 0.5, leafNoise ).mul( 0.6 ).add( 0.4 ) );
		const through = diffuseColor.rgb.pow( vec3( 0.75 ) ).mul( vec3( 1.25, 1.3, 0.55 ) ).mul( sunColorUniform ).mul( back.mul( thin ).mul( leafLight ).mul( needles ? 0.45 : 0.8 ) ).mul( terrainSun() ).mul( cloudShade() );
		m.emissiveNode = m.emissiveNode.add( through );
		const wp = positionLocal, hgt = smoothstep( low, high + 3, positionGeometry.y );
		const sway = sin( time.mul( 1.1 ).add( wp.x.mul( 0.21 ) ).add( wp.z.mul( 0.17 ) ) ).mul( hgt ).mul( 0.07 );
		const flutter = sin( time.mul( 2.3 ).add( wp.x.mul( 0.8 ) ).add( wp.y.mul( 1.7 ) ).add( wp.z.mul( 1.1 ) ) ).mul( 0.012 );
		m.positionNode = wp.add( vec3( sway.add( flutter ), flutter.mul( 0.5 ), sway.mul( 0.6 ).sub( flutter.mul( 0.7 ) ) ) );
		return m;

	};

	const leafM = crownMaterial( { low: 4.5, high: 10 } );

	// the pack's trees and bushes: leaf cards (pack.js gives them soft normals). Cel tricks over the toon bands:
	// - the leaves cut out of the mask; the cut keeps its coverage down the mip chain (far crowns don't thin out)
	// - the painted crown: darker low, lighter on top, a slow mottle across it
	// - hue-shifted light: the side turned from the sun cool blue-green, the sunlit side warm yellow-green
	// - light through the leaves at the edges, toward the sun (as the other crowns)
	// - no outline around every card (the outline pass skips normal.w = 1); the wood keeps its outlines
	// - a sway, more up high, and a flutter
	const cardShadow = new WeakMap(); // (not in userData: that's serialized)
	const cardMaterial = ( mask, height, { light = 1, flutterAmp = 0.03, rimStrength = 0.3 } = {} ) => {

		// (the slow terms per vertex: cards overlap many deep, so per pixel the noises and the cloud and hill
		// shadows cost several ms)
		const leafNoise = varying( mx_noise_float( positionWorld.mul( 0.9 ) ) );
		const shadowed = varying( terrainSun().mul( cloudShade() ) );
		const a = texture( mask, uv() ).a;
		const lod = max( log2( max( length( dFdx( uv().mul( 512 ) ) ), length( dFdy( uv().mul( 512 ) ) ) ) ), 0 );
		const shade = mix( float( 0.66 ), float( 1.12 ), smoothstep( height * 0.3, height, positionGeometry.y ) );
		const sunSide = smoothstep( - 0.35, 0.45, dot( normalWorld, sunDirUniform ) );
		const col = color( 0xffffff ).mul( shade ).mul( leafNoise.mul( 0.14 ).add( 1 ) ).mul( mix( vec3( 0.8, 0.95, 1.1 ), vec3( 1.07, 1.03, 0.88 ), sunSide ) );
		const m = toon( { colorNode: vec4( col, a.mul( lod.mul( 0.35 ).add( 1 ) ) ), rimStrength } );
		m.alphaTest = 0.5;
		m.mrtNode = mrt( { normal: vec4( normalView, 1 ) } );
		cardShadow.set( m, shadowed ); // (the hills' and clouds' shadow on the cards: per vertex)
		const V = cameraPosition.sub( positionWorld ).normalize();
		const back = pow( max( dot( V.negate(), sunDirUniform ), 0 ), 2.5 );
		const thin = pow( float( 1 ).sub( abs( dot( normalWorld, V ) ) ), 1.6 ).mul( 0.9 ).add( 0.1 ).mul( smoothstep( - 0.3, 0.5, leafNoise ).mul( 0.6 ).add( 0.4 ) );
		m.emissiveNode = m.emissiveNode.add( diffuseColor.rgb.pow( vec3( 0.75 ) ).mul( vec3( 1.25, 1.3, 0.55 ) ).mul( sunColorUniform ).mul( back.mul( thin ).mul( leafLight ).mul( light ) ).mul( shadowed ) );
		const wp = positionLocal, hgt = smoothstep( 0, height, positionGeometry.y );
		const sway = sin( time.mul( 1.1 ).add( wp.x.mul( 0.21 ) ).add( wp.z.mul( 0.17 ) ) ).mul( hgt ).mul( 0.012 * height );
		const flutter = sin( time.mul( 2.6 ).add( wp.x.mul( 0.9 ) ).add( wp.y.mul( 1.7 ) ).add( wp.z.mul( 1.2 ) ) ).mul( flutterAmp );
		m.positionNode = wp.add( vec3( sway.add( flutter ), flutter.mul( 0.5 ), sway.mul( 0.6 ).sub( flutter.mul( 0.7 ) ) ) );
		return m;

	};
	const paintedM = ( map, rim = 0.2 ) => toon( { colorNode: texture( map, uv() ).rgb, rimStrength: rim } );
	const needleM = crownMaterial( { low: 1.5, high: 11, needles: true } );

	const cactusM = toon( { col: 0xffffff, rimStrength: 0.3 } );
	const m4 = new THREE.Matrix4(), sv = new THREE.Vector3();
	const leafColors = [ new THREE.Color( 0x5f9e38 ), new THREE.Color( 0x7fb53e ), new THREE.Color( 0x4c8a3a ), new THREE.Color( 0x93b847 ) ];
	const needleColors = [ new THREE.Color( 0x3b7d4e ), new THREE.Color( 0x4a8a50 ), new THREE.Color( 0x33704a ) ];
	const cactusColors = [ new THREE.Color( 0x5d9a3e ), new THREE.Color( 0x4f8a45 ), new THREE.Color( 0x6aa548 ) ];
	const pick = ( arr, t ) => arr[ Math.floor( t * arr.length ) % arr.length ];

	const instanced = ( geo, mat, list, place, colors = null, { cast = true, capacity = list.length, shadowOnly = false } = {} ) => {

		const mesh = new THREE.InstancedMesh( geo, mat, Math.max( 1, capacity ) );
		list.forEach( ( t, i ) => {

			place( t );
			mesh.setMatrixAt( i, m4 );
			if ( colors ) mesh.setColorAt( i, pick( colors, t.hue ).clone().offsetHSL( ( t.hue - 0.5 ) * 0.03, 0, ( t.hue - 0.5 ) * 0.08 ) );

		} );
		mesh.castShadow = cast; mesh.receiveShadow = true;
		if ( shadowOnly ) mesh.layers.set( 1 );
		if ( capacity === 0 ) mesh.count = 0; // (an empty list: no stray instance at the origin)
		mesh.computeBoundingSphere();
		scene.add( mesh );
		return mesh;

	};

	const forestKinds = []; // (the trees and bushes, for forest.js)
	const at = ( t, dy, scale ) => { q.setFromAxisAngle( up, t.rot ); m4.compose( v.set( t.x, t.y + dy * t.s, t.z ), q, sv.setScalar( scale * t.s ) ); };
	if ( pack ) {

		const shadowM = new THREE.MeshBasicNodeMaterial(); // (drawn only into the shadow map)
		const woodM = { bark: paintedM( tex.sgBark ), birch: paintedM( tex.sgBirch ) };
		const maskOf = { leaf: tex.sgLeaf, birchleaf: tex.sgBirchleaf, bushleaf: tex.sgBushleaf };
		const birchColors = [ new THREE.Color( 0x8fbf4a ), new THREE.Color( 0x7cb045 ), new THREE.Color( 0xa3c552 ) ];
		pack.trees.forEach( ( kind, k ) => forestKinds.push( {
			name: 'broadleaf', list: broad.filter( ( t, i ) => i % pack.trees.length === k ),
			parts: [
				{ geo: kind.wood, mat: woodM[ kind.bark ] },
				{ geo: kind.leaves, mat: cardMaterial( maskOf[ kind.leaf ], kind.height ), colors: kind.leaf === 'birchleaf' ? birchColors : leafColors, leaf: true, cutout: true, cast: false },
				{ geo: kind.shadow, mat: shadowM, shadowOnly: true }
			]
		} ) );
		pack.bushes.forEach( ( kind, k ) => forestKinds.push( {
			name: 'bush', list: bushes.filter( ( t ) => t.kind === k ), dy: - 0.1, impostor: false,
			parts: [
				...( kind.wood ? [ { geo: kind.wood, mat: woodM.bark, cast: bushShadows } ] : [] ),
				{ geo: kind.leaves, mat: cardMaterial( maskOf.bushleaf, kind.height, { light: 0.7, flutterAmp: 0.02 } ), colors: leafColors, leaf: true, cutout: true, cast: bushShadows }
			]
		} ) );
		// pines: the pack has none — built its way (pack.js: a bark trunk, branch whorls of needle-sprig cards)
		const needles = needleMask( seed );
		const pineColors = [ new THREE.Color( 0x2c6a3c ), new THREE.Color( 0x37763f ), new THREE.Color( 0x285c3a ) ]; // (deeper than the solid crowns': lit cards read paler)
		const pines = [ 0, 1 ].map( ( k ) => pineTree( mulberry32( 77 + k * 5 ), 12 + k * 1.2 ) );
		// (no simplification for the needle cards, as the flowers: every card is a separate island, and the
		// simplifier's coarser levels prune whole cards — its level 2 dropped the crown's upper half, 1272 → 318
		// triangles, at ~165 m at 1080p: the tops of the pines came and went with the distance. 1272 triangles a pine;
		// pineLod=1 in the URL: the old levels, to compare)
		if ( pipeline?.isMeshletDrawingPipeline && new URLSearchParams( location.search ).get( 'pineLod' ) !== '1' ) for ( const kind of pines ) { const c = createMeshlets( kind.leaves ); c.lodCount = 1; pipeline._clusters.set( kind.leaves, c ); }
		pines.forEach( ( kind, k, all ) => forestKinds.push( {
			name: 'conifer', list: conifer.filter( ( t, i ) => i % all.length === k ),
			parts: [
				{ geo: kind.wood, mat: woodM.bark },
				{ geo: kind.leaves, mat: cardMaterial( needles, kind.height, { light: 0.6, flutterAmp: 0.015, rimStrength: 0.08 } ), colors: pineColors, leaf: true, cutout: true, cast: false },
				{ geo: kind.shadow, mat: shadowM, shadowOnly: true }
			]
		} ) );
		instanced( pack.lantern, paintedM( tex.sgLantern, 0.3 ), lanterns, ( t ) => at( t, - 0.05, 1 ) ).name = 'lantern';
		instanced( pack.bridge, paintedM( tex.sgBridge, 0.3 ), bridges, ( t ) => { q.setFromAxisAngle( up, t.rot ).multiply( qx.setFromAxisAngle( xAxis, t.pitch ) ); m4.compose( v.set( t.x, t.y, t.z ), q, sv.set( t.hs, t.hs, t.len ) ); } ).name = 'bridge';

	} else broadKinds.forEach( ( kind, k ) => forestKinds.push( {
		name: 'broadleaf', list: broad.filter( ( t, i ) => i % broadKinds.length === k ),
		parts: [ { geo: kind.wood, mat: barkM }, { geo: kind.crown, mat: leafM, colors: leafColors, leaf: true } ]
	} ) );
	if ( ! pack ) coniferKinds.forEach( ( kind, k ) => forestKinds.push( {
		name: 'conifer', list: conifer.filter( ( t, i ) => i % coniferKinds.length === k ), scale: 1.05,
		parts: [ { geo: kind.wood, mat: barkM }, { geo: kind.crown, mat: needleM, colors: needleColors, leaf: true } ]
	} ) );
	// near: the real trees in a ring around the player; far: impostors (forest.js)
	const forest = createForest( { renderer, scene, kinds: forestKinds, half: HALF, ring: treeRing, impostors, gradientMap: GRADIENT, rim } );
	// the trees and bushes (wood, leaves, shadow stand-ins, the impostors): the menu's "trees" switch (performance tests)
	const treeMeshes = [ ...forest.meshes, ...forest.cards ];
	if ( tex ) {

		// skin: the rib (or pad) shading over a green that wanders from plant to plant, pale spines on the areoles;
		// a strong rim — the spines catching the light along the edges
		const cactusMat = ( pad ) => {

			const t = texture( tex.cactus, uv() );
			const tint = mix( color( pad ? 0x5f9440 : 0x4a8443 ), color( pad ? 0x86ad4c : 0x6aa548 ), smoothstep( - 0.4, 0.4, mx_noise_float( positionWorld.mul( 0.07 ) ) ) );
			const body = tint.mul( detailMulF( pad ? t.b : t.r, pad ? 1 : 0.9 ) );
			return toon( { colorNode: mix( body, color( 0xeee4c4 ), ( pad ? t.a : t.g ).mul( 0.9 ) ), rimStrength: 0.75 } );

		};
		const ribM = cactusMat( false ), padM = cactusMat( true );
		cactusKinds().forEach( ( kind, k, all ) => { instanced( kind.g, kind.pad ? padM : ribM, cacti.filter( ( t, i ) => ( i * 7 + 3 ) % all.length === k ), ( t ) => at( t, - 0.2, 1 ) ).name = 'cactus'; } );

	} else instanced( cactusGeometry(), cactusM, cacti, ( t ) => at( t, - 0.2, 1 ), cactusColors );

	// ---- rocks and boulders: more in the mountains and the dry country
	const rockSpots = [];
	for ( let gz = - HALF + 4; gz < HALF - 4; gz += 16 ) for ( let gx = - HALF + 4; gx < HALF - 4; gx += 16 ) {

		const x = gx + ( rand() - 0.5 ) * 15, z = gz + ( rand() - 0.5 ) * 15, r = rand(), rocky = bioAt( x, z, 3 );
		if ( r > 0.05 + rocky * 0.45 || Math.hypot( x, z - 6 ) < 14 || ! kept( x, z, 3 ) ) continue;
		const s = 0.4 + Math.pow( rand(), 3 ) * ( 2.4 + rocky * 5 );
		const y = heightAt( x, z );
		if ( y < SEA - 1 ) continue;
		rockSpots.push( { x, y, z, s, rot: rand() * Math.PI * 2, hue: rand() } );
		if ( s > 0.9 ) colliders.push( [ x, z, 0.85 * s ] );

	}

	const rockG = blob( 1, 2, noise, 3.3, 0.32 );
	const moss = smoothstep( 0.35, 0.75, normalWorld.y );
	const rockDetail = tex ? detailMul( triplanar( tex.rock, positionWorld, normalWorld, 1 / 1.8 ), 0.8 ) : float( 1 );
	const rockM = toon( { colorNode: snowNode( mix( color( 0x9a978c ), color( 0x7aa344 ), moss.mul( 0.8 ).mul( float( 1 ).sub( smoothstep( SNOW - 120, SNOW - 30, positionWorld.y ) ) ) ).mul( rockDetail ) ), rimStrength: 0.25 } ); // (no moss up high; snow above the snow line)
	const rockMesh = instanced( rockG, rockM, rockSpots, ( t ) => { q.setFromEuler( new THREE.Euler( t.hue, t.rot, t.hue * 0.7 ) ); m4.compose( v.set( t.x, t.y - 0.25 * t.s, t.z ), q, sv.set( t.s * 1.3, t.s * 0.8, t.s ) ); } );

	// ---- grass: the stylized-grass look (github.com/James-Smyth/three-grass-demo, MIT, WebGL) for WebGPU and the
	// meshlet pipeline. As there: thin five-vertex blades (wide base, narrow middle, a tip bent off to one side), ~95 per
	// m², swaying from the middle up, and every blade coloured by the FIELD under its root — here the world's ground
	// colour map, so the grass is the terrain's own paint and the ring of grass has no edge; cloud shadows drift over it
	// (cloudShade). Differences: the pipeline draws front faces only (each blade carries both windings) and has no
	// vertex colours (the blade's height comes from its position); blades come in instanced 2 m patches sheared onto
	// the slope, in 24 m chunks around the player; lit like the ground (normals up) rather than unlit, so shadows,
	// time of day and night apply; dark roots, bright tips.
	const GCH = 24, GR = 3, GN = 2 * GR + 1, PATCH = 2, PPC = ( GCH / PATCH ) ** 2, FCAP = 48, BLADES = 380;
	// levels of detail by THINNING, not simplification: the patch's blades come in three interleaved sets, each its own
	// instanced mesh over its own ring of chunks — set 0 (95 blades) to 3 chunks out, set 1 (95) to 2, set 2 (190) to 1
	// — and every blade of a set grows from nothing as its ring comes in (no blade ever appears or vanishes whole).
	// The meshlet pipeline's own levels of detail are off for the grass (one level): meshoptimizer simplifies a patch
	// of thin blades by deleting blades, from 4 m out at a 1 px error — grass popping in in front of the player.
	// grassLevel: 'full' as above (~1.3 M blades in reach); 'low' (phones: ~0.47 M, 37 %) the two sparser sets one ring
	// nearer each — the grass ends at ~44 m, not ~68, and the densest set near the player is left out; 'off' none
	const SETS = {
		full: [ { from: 0, to: 95, ring: 3, fade: [ 52, 68 ] }, { from: 95, to: 190, ring: 2, fade: [ 30, 44 ] }, { from: 190, to: BLADES, ring: 1, fade: [ 12, 21 ] } ],
		low: [ { from: 0, to: 95, ring: 2, fade: [ 30, 44 ] }, { from: 95, to: 190, ring: 1, fade: [ 12, 21 ] } ],
		off: []
	}[ grassLevel ] ?? [];
	if ( pipeline?.isMeshletDrawingPipeline ) await meshletsReady;
	const fy = positionGeometry.y.clamp( 0, 1 ); // height up the blade (blades are 0.55–1 m)
	const bend = fy.mul( fy );
	// wind from the middle up (the demo's tip / centre split as a curve), gusts travelling across the field
	// (grassWind false: none — still grass and flowers, a lighter vertex shader: phones)
	const swayAt = ( p ) => {

		const phase = time.mul( 1.6 ).sub( p.x.mul( 0.3 ) ).sub( p.y.mul( 0.12 ) );
		return sin( phase ).mul( 0.2 ).add( sin( phase.mul( 2.3 ).add( positionGeometry.x.mul( 9 ) ) ).mul( 0.05 ) ).add( 0.1 );

	};

	const SWAY = vec2( 0.93, 0.37 );
	// colour from the field under the blade's ROOT: the pixel's place less the wind's push (else the colour slides
	// along the blade as it sways — the field's 2 m mottle washing over the grass)
	const root = grassWind ? positionWorld.xz.sub( SWAY.mul( swayAt( positionWorld.xz ) ).mul( bend ) ) : positionWorld.xz;
	const field = fieldColor( texture( fineC, uvFine( root ) ).rgb, root );
	const grassColor = mix( field.mul( 0.62 ), field.mul( 1.18 ), pow( fy, 1.3 ) );
	// (the eye as a plain uniform: the pipeline also evaluates positionNode in its culling pass, which has no camera)
	const uEye = uniform( new THREE.Vector3() );
	const wp = positionLocal; // (an instanced mesh's positionLocal includes the instance transform: ~world here)
	// thinning with distance, per blade: a target density falling with the square of the distance past THIN m (the
	// ground's screen area per m² falls about so), taken from the sets in reach (their fades); each blade has a stable
	// random rank and shrinks away to a point once the share of its set's blades kept falls below it — collapsed, its
	// triangles have no area and the GPU drops them before rasterizing (no ~1 px slivers on the horizon: the costliest
	// triangles there are, 2 × 2 pixel quads shaded for a sliver, and binned per triangle on phones). The blades left
	// widen up to 2× far away, so the field still reads as grass (the ground under it is painted the same)
	const uThin = uniform( grassThin ?? ( grassLevel === 'low' ? 7 : 10 ) );
	const rootG = normalGeometry.xz; // (the blade's root, bladePatch)
	const rootW = wp.xz.sub( positionGeometry.xz.sub( rootG ) ); // (the instance shear leaves x and z as they are)
	const bladeDist = distance( rootW, uEye.xz );
	const growOf = ( set ) => smoothstep( set.fade[ 1 ], set.fade[ 0 ], bladeDist );
	const inReach = SETS.reduce( ( a, set ) => a.add( growOf( set ).mul( set.to - set.from ) ), float( 0 ) );
	const wanted = float( BLADES ).mul( min( 1, uThin.div( max( bladeDist, 0.01 ) ).pow( 2 ) ) );
	const keep = min( 1, wanted.div( max( inReach, 1 ) ) );
	const rank = fract( sin( dot( mod( rootW, 97 ), vec2( 12.9898, 78.233 ) ) ).mul( 43758.5453 ) );
	const widen = clamp( pow( float( BLADES ).div( max( wanted, 1 ) ), 0.25 ), 1, 2 );
	const grassSets = SETS.map( ( set ) => {

		const geo = bladePatch( mulberry32( 5 ), PATCH, BLADES, set.from, set.to );
		if ( pipeline?.isMeshletDrawingPipeline ) {

			const c = createMeshlets( geo );
			c.lodCount = 1;
			pipeline._clusters.set( geo, c ); // (PRIVATE API, as meshlet-adopt.js)

		}

		const m = toon( { colorNode: grassColor, rimStrength: 0.15 } );
		m.normalNode = cameraViewMatrix.mul( vec4( 0, 1, 0, 0 ) ).xyz; // (up, in view space: see bladePatch)
		// k: the blade's size, 0 (gone: a point) … 1 — the set's fade at the ring's edge times the thinning
		const k = growOf( set ).mul( smoothstep( rank.mul( 0.8 ), rank.add( 0.001 ), keep ) );
		const d = grassWind ? SWAY.mul( swayAt( wp.xz ) ).mul( bend ) : vec2( 0 );
		const xz = rootW.add( positionGeometry.xz.sub( rootG ).mul( k.mul( widen ) ) ).add( d.mul( k ) );
		m.positionNode = vec3( xz.x, wp.y.sub( positionGeometry.y.mul( float( 1 ).sub( k ) ) ), xz.y );
		const mesh = instanced( geo, m, [], null, null, { cast: false, capacity: GN * GN * PPC } );
		mesh.frustumCulled = false;
		return Object.assign( set, { mesh } );

	} );
	const patchCache = new Map(); // slot → the patch matrices of its chunk
	// flowers: the pack's 5 painted kinds (cut-out cards, normals up: lit like the ground), else small balls
	let flowerM = toon( { col: 0xffffff, rimStrength: 0.2 } );
	if ( pack ) {

		const t = texture( tex.sgFlowers, uv() );
		const lod = max( log2( max( length( dFdx( uv().mul( 512 ) ) ), length( dFdy( uv().mul( 512 ) ) ) ) ), 0 );
		flowerM = toon( { colorNode: vec4( t.rgb.mul( 1.1 ), t.a.mul( lod.mul( 0.3 ).add( 1 ) ) ), rimStrength: 0.15 } );
		flowerM.alphaTest = 0.5;
		flowerM.mrtNode = mrt( { normal: vec4( normalView, 1 ) } );
		if ( grassWind ) {

			const d = SWAY.mul( swayAt( positionLocal.xz ) ).mul( positionGeometry.y.mul( 0.9 ) );
			flowerM.positionNode = positionLocal.add( vec3( d.x, 0, d.y ) );

		}

	}

	// (no simplification for the flowers' few-dozen-triangle cards: the cluster levels broke the petals up, by the
	// distance — as the grass blades)
	const flowerSets = ( pack ? pack.flowers : [ mergeGeometries( [ tidy( new THREE.IcosahedronGeometry( 0.09, 1 ) ) ] ) ] )
		.map( ( g ) => {

			if ( pipeline?.isMeshletDrawingPipeline ) { const c = createMeshlets( g ); c.lodCount = 1; pipeline._clusters.set( g, c ); }
			return g;

		} )
		.map( ( g ) => instanced( g, flowerM, [], null, null, { cast: false, capacity: GN * GN * FCAP } ) );
	const flowers = flowerSets[ 0 ];
	const flowerColors = [ new THREE.Color( 0xfff7e0 ), new THREE.Color( 0xffd84a ), new THREE.Color( 0xb48cff ), new THREE.Color( 0xff8fb0 ) ];
	const zero = new THREE.Matrix4().makeScale( 0, 0, 0 );
	for ( const fl of flowerSets ) for ( let i = 0; i < fl.count; i ++ ) { fl.setMatrixAt( i, zero ); if ( ! pack ) fl.setColorAt( i, flowerColors[ 0 ] ); }
	for ( const { mesh } of grassSets ) for ( let i = 0; i < mesh.count; i ++ ) mesh.setMatrixAt( i, zero );
	for ( const fl of flowerSets ) { fl.frustumCulled = false; fl.count = GN * GN * FCAP; }
	const slots = new Map(), free = [ ...Array( GN * GN ).keys() ];
	let lastChunk = null, tuftsShown = 0;
	const fillChunk = ( slot, cx, cz ) => {

		const r = mulberry32( ( cx * 73856093 ) ^ ( cz * 19349663 ) ^ seed );
		let k = 0, f = 0;
		const fk = flowerSets.map( () => 0 );
		const cache = new Float32Array( PPC * 16 );
		for ( let gz = 0; gz < GCH; gz += PATCH ) for ( let gx = 0; gx < GCH; gx += PATCH ) {

			const x = cx * GCH + gx + PATCH / 2, z = cz * GCH + gz + PATCH / 2;
			// (sparser under the trees: canopyGrass 0.45; phones 0.65 — little grass on the forest floor, where it's
			// mostly hidden behind trunks and leaves but still shaded)
			const g = bioAt( x, z, 2 ) * ( 1 - bioAt( x, z, 1 ) * canopyGrass );
			const y = heightAt( x, z );
			if ( g < 0.25 + r() * 0.2 || y < SEA + 0.3 || ! kept( x, z, 1 ) || Math.abs( x ) > HALF - 2 || Math.abs( z ) > HALF - 2 ) continue;
			// shear onto the slope: blades stay upright, roots follow the ground; shorter where the grass is sparse
			const dx = ( heightAt( x + 0.5, z ) - heightAt( x - 0.5, z ) ), dz = ( heightAt( x, z + 0.5 ) - heightAt( x, z - 0.5 ) );
			const sy = 0.7 + 0.35 * Math.min( 1, g );
			m4.set( 1, 0, 0, x, dx, sy, dz, y - 0.03, 0, 0, 1, z, 0, 0, 0, 1 );
			m4.toArray( cache, 16 * k ++ );
			if ( f < FCAP && r() < 0.18 * ( 1 - bioAt( x, z, 1 ) ) ) {

				const fx = x + ( r() - 0.5 ) * PATCH, fz = z + ( r() - 0.5 ) * PATCH;
				if ( pack ) {

					// a little clump of one kind, standing a bit over the grass
					const kind = Math.floor( r() * flowerSets.length ), s = 1.7 + r() * 0.7;
					q.setFromAxisAngle( up, r() * Math.PI * 2 ); m4.compose( v.set( fx, heightAt( fx, fz ) - 0.03, fz ), q, sv.setScalar( s ) );
					flowerSets[ kind ].setMatrixAt( slot * FCAP + fk[ kind ] ++, m4 ); f ++;

				} else {

					const s = 0.45 + r() * 0.35;
					q.identity(); m4.compose( v.set( fx, heightAt( fx, fz ) + 0.55 + r() * 0.25, fz ), q, sv.setScalar( s ) );
					flowers.setMatrixAt( slot * FCAP + f, m4 );
					flowers.setColorAt( slot * FCAP + f ++, pick( flowerColors, r() ) );

				}

			}

		}

		for ( let i = k; i < PPC; i ++ ) zero.toArray( cache, 16 * i );
		patchCache.set( slot, cache );
		if ( pack ) flowerSets.forEach( ( fl, kind ) => { for ( let i = fk[ kind ]; i < FCAP; i ++ ) fl.setMatrixAt( slot * FCAP + i, zero ); } );
		else for ( let i = f; i < FCAP; i ++ ) flowers.setMatrixAt( slot * FCAP + i, zero );
		return k * BLADES;

	};

	const counts = new Map();
	const update = ( pos ) => {

		uEye.value.copy( pos );
		forest.update( pos, 68, viewHeight ); // (the trees' ring and impostors: every frame, it returns early)
		const cx = Math.floor( pos.x / GCH ), cz = Math.floor( pos.z / GCH ), key = cx + ',' + cz;
		if ( key === lastChunk ) return;
		lastChunk = key;
		const want = new Set();
		for ( let dz = - GR; dz <= GR; dz ++ ) for ( let dx = - GR; dx <= GR; dx ++ ) want.add( ( cx + dx ) + ',' + ( cz + dz ) );
		for ( const [ k, s ] of slots ) if ( ! want.has( k ) ) { slots.delete( k ); free.push( s ); tuftsShown -= counts.get( k ); counts.delete( k ); }
		for ( const k of want ) if ( ! slots.has( k ) ) {

			const s = free.pop(), [ x, z ] = k.split( ',' ).map( Number );
			slots.set( k, s );
			const c = fillChunk( s, x, z );
			counts.set( k, c ); tuftsShown += c;

		}

		// terrain shadow casters: only tiles the 70 m shadow map can reach. Every object costs the renderer and the
		// pipeline a few µs a frame per pass (≈ 4 µs per tile: the reason the tiles are 256 m, not 128 m)
		for ( const t of innerTiles ) t.castShadow = Math.hypot( t.position.x - pos.x, t.position.z - pos.z ) < 400;
		// each set's chunks: those within its ring of the player's chunk
		for ( const set of grassSets ) {

			const arr = set.mesh.instanceMatrix.array;
			for ( const [ k, s ] of slots ) {

				const [ x, z ] = k.split( ',' ).map( Number );
				if ( Math.max( Math.abs( x - cx ), Math.abs( z - cz ) ) <= set.ring ) arr.set( patchCache.get( s ), s * PPC * 16 );
				else for ( let i = 0; i < PPC; i ++ ) zero.toArray( arr, ( s * PPC + i ) * 16 );

			}

			set.mesh.instanceMatrix.needsUpdate = true;

		}

		for ( const fl of flowerSets ) fl.instanceMatrix.needsUpdate = true;
		if ( ! pack ) flowers.instanceColor.needsUpdate = true;

	};

	// ---- terrain shadow (see terrainShadowRT), recomputed when the light has moved
	const shadowQuad = new THREE.QuadMesh( new THREE.MeshBasicNodeMaterial( { colorNode: Fn( () => {

		const p = screenUV.mul( WORLD ).sub( HALF );
		const y0 = hAt( p ).add( 1.0 );
		const l = max( length( sunDirUniform.xz ), 1e-3 );
		const d = sunDirUniform.xz.div( l ), tanEl = sunDirUniform.y.div( l );
		const occ = float( - 1 ).toVar();
		for ( let i = 0; i < 48; i ++ ) { // 6 m … ~7 km, geometric steps (over the outer ring too)

			const t = 6 * Math.pow( 1.16, i );
			occ.assign( max( occ, hAt( p.add( d.mul( t ) ) ).sub( y0.add( tanEl.mul( t ) ) ).div( t ) ) );

		}

		return vec3( float( 1 ).sub( smoothstep( - 0.015, 0.025, occ ) ) ); // soft over the sun's disc

	} )() } ) );
	const lastDir = new THREE.Vector3( 0, 0, 0 );
	let newest = 0, shadowAt = 0, shadowEvery = 1;
	const updateTerrainShadow = ( renderer ) => {

		const now = performance.now() / 1000;
		// the fade from the map before to the newest, over the time the last one took to come (0.15–3 s)
		const fade = Math.min( 1, ( now - shadowAt ) / shadowEvery );
		uTerrainMix.value = newest === 1 ? fade : 1 - fade;
		const d = lastDir.dot( sunDirUniform.value );
		if ( d > 0.99999 ) return; // (~0.25°)
		const jump = d < 0.9998 || lastDir.lengthSq() === 0; // (~1.1°: the time set, not passing — no fade)
		lastDir.copy( sunDirUniform.value );
		shadowEvery = THREE.MathUtils.clamp( now - shadowAt, 0.15, 3 ); shadowAt = now;
		newest = 1 - newest;
		const prev = renderer.getRenderTarget();
		for ( const i of jump ? [ 0, 1 ] : [ newest ] ) {

			renderer.setRenderTarget( terrainShadowRTs[ i ] );
			shadowQuad.render( renderer );

		}

		renderer.setRenderTarget( prev );
		uTerrainMix.value = newest === 1 ? 0 : 1; // (the map before, fully, at first)

	};

	scene.traverse( ( o ) => { if ( o.isMesh && o.receiveShadow && o.material !== outerMat ) o.material.receivedShadowNode = cardShadow.has( o.material ) ? ( ( sh ) => ( s ) => s.mul( sh ) )( cardShadow.get( o.material ) ) : terrainShadowNode; } );

	return {
		scene, sun, time, treeMeshes, forest, colliders,
		// (for the menu's benchmark)
		parts: { rocks: [ rockMesh ], grass: grassSets.map( ( s ) => s.mesh ), flowers: flowerSets }, heightAt, height: heightAt, deckAt, bioAt, half: HALF, size: WORLD, outer: OUTER, cell, update,
		updateTerrainShadow, terrainShadowNode, 
		spawn: { x: 1.5, z: 14, yaw: 0 },
		get tufts() { return tuftsShown; },
		maps: { fine, coarse }, // (debugging: the grids)
		counts: { broadleaf: broad.length, conifer: conifer.length, cacti: cacti.length, rocks: rockSpots.length, tiles: tileTotal, terrainTris, gridMs: tGrid, tilesMs: tTiles, ms: performance.now() - t0 }
	};

}
