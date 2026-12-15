// The "SG Environment" asset pack (Ghibli-style; see models/README.md): trees, bushes, flowers, a stone lantern and
// a bridge, as GLB (Blender export of the pack's FBX; Draco-compressed geometry is read too). Returns plain
// geometries in metres, ground at y 0, ready to instance; the materials are world.js's.
//
// The trees and bushes are clouds of leaf cards (cut-out masks). Made to look like soft painted volumes, the usual
// way for stylized card trees: every leaf vertex takes a normal from the shape it belongs to — out of its local
// clump (the leaves within ~1.3 m) blended with out of the whole crown (as an ellipsoid) — so the toon bands sweep
// across clumps and the crown, never across single cards. Cards are made two-sided by a reversed copy (the meshlet
// pipeline draws front faces only); both sides keep the soft normal.
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const isLeaf = ( name ) => /leaf|bush/i.test( name );

// position, normal, uv only (zeros where missing), indexed
function clean( g ) {

	const out = new THREE.BufferGeometry();
	const n = g.attributes.position.count;
	out.setAttribute( 'position', g.attributes.position.clone() );
	if ( g.attributes.normal ) out.setAttribute( 'normal', g.attributes.normal.clone() );
	out.setAttribute( 'uv', g.attributes.uv ? g.attributes.uv.clone() : new THREE.Float32BufferAttribute( new Float32Array( n * 2 ), 2 ) );
	out.setIndex( g.index ? g.index.clone() : [ ...Array( n ).keys() ] );
	if ( ! out.attributes.normal ) out.computeVertexNormals();
	return out;

}

function twoSided( g ) {

	const idx = g.index.array, n = idx.length, both = new Uint32Array( n * 2 );
	both.set( idx );
	for ( let i = 0; i < n; i += 3 ) { both[ n + i ] = idx[ i ]; both[ n + i + 1 ] = idx[ i + 2 ]; both[ n + i + 2 ] = idx[ i + 1 ]; }
	g.setIndex( new THREE.BufferAttribute( both, 1 ) );
	return g;

}

// soft normals: out of the local clump (vertices within ~cell) and out of the crown's ellipsoid
function softNormals( g, { cell = 1.3, local = 0.45, crown = 0.75, lift = 0.15 } = {} ) {

	g.computeBoundingBox();
	const bb = g.boundingBox, C = bb.getCenter( new THREE.Vector3() ), E = bb.getSize( new THREE.Vector3() ).multiplyScalar( 0.5 );
	const p = g.attributes.position, nrm = g.attributes.normal, cells = new Map();
	const key = ( x, y, z ) => x + ',' + y + ',' + z;
	for ( let i = 0; i < p.count; i ++ ) {

		const k = key( Math.floor( p.getX( i ) / cell ), Math.floor( p.getY( i ) / cell ), Math.floor( p.getZ( i ) / cell ) );
		const c = cells.get( k ) || cells.set( k, [ 0, 0, 0, 0 ] ).get( k );
		c[ 0 ] += p.getX( i ); c[ 1 ] += p.getY( i ); c[ 2 ] += p.getZ( i ); c[ 3 ] ++;

	}

	const v = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), m = new THREE.Vector3();
	for ( let i = 0; i < p.count; i ++ ) {

		v.fromBufferAttribute( p, i );
		const cx = Math.floor( v.x / cell ), cy = Math.floor( v.y / cell ), cz = Math.floor( v.z / cell );
		m.set( 0, 0, 0 ); let w = 0;
		for ( let dz = - 1; dz <= 1; dz ++ ) for ( let dy = - 1; dy <= 1; dy ++ ) for ( let dx = - 1; dx <= 1; dx ++ ) {

			const c = cells.get( key( cx + dx, cy + dy, cz + dz ) );
			if ( c ) { m.x += c[ 0 ]; m.y += c[ 1 ]; m.z += c[ 2 ]; w += c[ 3 ]; }

		}

		m.divideScalar( w );
		a.subVectors( v, m ); if ( a.lengthSq() < 1e-6 ) a.set( 0, 1, 0 ); a.normalize();
		b.subVectors( v, C ).divide( E ).normalize();
		a.multiplyScalar( local ).addScaledVector( b, crown ).add( m.set( 0, lift, 0 ) ).normalize();
		nrm.setXYZ( i, a.x, a.y, a.z );

	}

	return g;

}

// the shadow stand-in for a card crown: a sphere pushed out, in each of its directions, to the leaves' extent
// that way (the crown's convex outline), at 88 % — alpha-tested cards in the shadow map cost ~14 ms at 1080p in a
// forest; this casts a soft, round crown shadow for almost nothing
function shrinkWrap( leaves, detail = 3, scale = 0.88 ) {

	leaves.computeBoundingBox();
	const C = leaves.boundingBox.getCenter( new THREE.Vector3() ), lp = leaves.attributes.position;
	let g = new THREE.IcosahedronGeometry( 1, detail );
	g.deleteAttribute( 'normal' ); g.deleteAttribute( 'uv' );
	g = mergeVertices( g );
	const p = g.attributes.position, d = new THREE.Vector3(), v = new THREE.Vector3();
	for ( let i = 0; i < p.count; i ++ ) {

		d.fromBufferAttribute( p, i ).normalize();
		let r = 0;
		for ( let j = 0; j < lp.count; j ++ ) r = Math.max( r, v.fromBufferAttribute( lp, j ).sub( C ).dot( d ) );
		p.setXYZ( i, C.x + d.x * r * scale, C.y + d.y * r * scale, C.z + d.z * r * scale );

	}

	g.computeVertexNormals();
	return g;

}

// a model's parts (world transforms baked in), grounded (the lowest point at y 0, the base centred) and scaled to
// a height; split into wood and leaves by material name
function prepare( gltf, height, { base = 0.6 } = {} ) {

	gltf.scene.updateMatrixWorld( true );
	const wood = [], leaves = [];
	gltf.scene.traverse( ( o ) => {

		if ( ! o.isMesh ) return;
		const g = clean( o.geometry ).applyMatrix4( o.matrixWorld );
		( isLeaf( o.material?.name || '' ) ? leaves : wood ).push( g );

	} );
	const all = mergeGeometries( [ ...wood, ...leaves ].map( ( g ) => g.clone() ) );
	all.computeBoundingBox();
	const y0 = all.boundingBox.min.y, s = height / ( all.boundingBox.max.y - y0 );
	// the base: the centre of what's within `base` m of the ground (the trunk, the stem), else the box's
	const p = all.attributes.position; let bx = 0, bz = 0, n = 0;
	for ( let i = 0; i < p.count; i ++ ) if ( p.getY( i ) < y0 + base / s ) { bx += p.getX( i ); bz += p.getZ( i ); n ++; }
	const c = all.boundingBox.getCenter( new THREE.Vector3() );
	if ( n ) { c.x = bx / n; c.z = bz / n; }
	const fit = ( g ) => g.translate( - c.x, - y0, - c.z ).scale( s, s, s );
	return {
		wood: wood.length ? fit( mergeGeometries( wood ) ) : null,
		leaves: leaves.length ? fit( mergeGeometries( leaves ) ) : null
	};

}

import { DECODERS } from './paths.js';

export async function loadPack( here ) {

	const draco = new DRACOLoader().setDecoderPath( DECODERS + 'draco/' );
	const loader = new GLTFLoader().setDRACOLoader( draco );
	const get = ( name ) => loader.loadAsync( here + 'models/' + name + '.glb' );

	const tree = async ( name, height, leaf, bark ) => {

		const { wood, leaves } = prepare( await get( name ), height );
		return { wood, leaves: twoSided( softNormals( leaves ) ), shadow: shrinkWrap( leaves ), leaf, bark, height };

	};
	const flower = async ( name, height ) => {

		const { wood, leaves } = prepare( await get( name ), height, { base: 0.05 } );
		const g = wood || leaves;
		// lit like the ground under them: normals mostly up
		const nrm = g.attributes.normal, v = new THREE.Vector3();
		for ( let i = 0; i < nrm.count; i ++ ) { v.fromBufferAttribute( nrm, i ).multiplyScalar( 0.3 ).add( new THREE.Vector3( 0, 0.8, 0 ) ).normalize(); nrm.setXYZ( i, v.x, v.y, v.z ); }
		return twoSided( g );

	};
	const prop = async ( name, height ) => prepare( await get( name ), height, { base: 0.3 } ).wood;

	const [ trees, bushes, flowers, lantern, bridge ] = await Promise.all( [
		Promise.all( [
			tree( 'tree-oak1', 10.5, 'leaf', 'bark' ),
			tree( 'tree-oak2', 9.0, 'leaf', 'bark' ),
			tree( 'tree-birch1', 11.5, 'birchleaf', 'birch' ),
			tree( 'tree-birch2', 9.5, 'birchleaf', 'birch' )
		] ),
		Promise.all( [ tree( 'bush-large', 2.6, 'bushleaf', 'bark' ), tree( 'bush-small', 1.5, 'bushleaf', 'bark' ) ] ),
		Promise.all( [ [ 'flower-blue', 0.55 ], [ 'flower-purple', 0.6 ], [ 'flower-white', 0.6 ], [ 'flower-daisy', 0.62 ], [ 'flower-yellow', 0.58 ] ].map( ( [ n, h ] ) => flower( n, h ) ) ),
		prop( 'lantern', 1.5 ),
		prop( 'bridge', 4.0 )
	] );
	draco.dispose();
	// the bridge spans along z
	bridge.computeBoundingBox();
	const sz = bridge.boundingBox.getSize( new THREE.Vector3() );
	if ( sz.x > sz.z ) bridge.rotateY( Math.PI / 2 );
	bridge.computeBoundingBox();
	// its walking surface, probed from above: the deck's height at the middle, its rim (a low kerb each side), the
	// half-width inside the kerbs and outside them, the middle (x, z) — all in the model's units (before instancing)
	const bb = bridge.boundingBox, mid = bb.getCenter( new THREE.Vector3() ), probe = new THREE.Mesh( bridge, new THREE.MeshBasicMaterial( { side: THREE.DoubleSide } ) );
	const ray = new THREE.Raycaster(), down = new THREE.Vector3( 0, - 1, 0 );
	const top = ( x ) => { ray.set( new THREE.Vector3( x, bb.max.y + 1, mid.z ), down ); const h = ray.intersectObject( probe )[ 0 ]; return h ? h.point.y : - Infinity; };
	const hw = ( bb.max.x - bb.min.x ) / 2, deckY = top( mid.x );
	let hwIn = hw;
	for ( let t = 0; t <= hw; t += hw / 64 ) if ( top( mid.x + t ) > deckY + 0.03 ) { hwIn = t; break; }
	const bridgeDeck = { y: deckY, rim: Math.max( 0, top( mid.x + ( hwIn + hw ) / 2 ) - deckY ), hw, hwIn, x: mid.x, z: mid.z };
	return { trees, bushes, flowers, lantern, bridge, bridgeSpan: bb.max.z - bb.min.z, bridgeDeck };

}

// ---- pines, made the pack's way (it has none): a bark trunk, and branch whorls up it, each branch covered in
// cards of needle sprigs (the mask painted below) — soft normals, two-sided, a shrink-wrapped shadow stand-in, the
// same leaf material as the pack's trees (tint, light through, flutter). height m; rand: mulberry32.
import { tube } from './trees.js';

// a 512² mask of a fir sprig, pointing up the card (v): a stem with side twigs, needles off both
export function needleMask( seed = 1 ) {

	const N = 512, cv = document.createElement( 'canvas' );
	cv.width = cv.height = N;
	const c = cv.getContext( '2d' );
	let s = seed >>> 0;
	const r = () => { s = ( s + 0x6D2B79F5 ) >>> 0; let t = s; t = Math.imul( t ^ ( t >>> 15 ), t | 1 ); t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 ); return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296; };
	c.fillStyle = '#fff'; c.strokeStyle = '#fff'; c.lineCap = 'round';
	// a needle: a tapered stroke from (x, y) at angle a (0: up the card), length l
	const needle = ( x, y, a, l, w ) => {

		const dx = Math.sin( a ), dy = - Math.cos( a ), nx = - dy, ny = dx;
		c.beginPath();
		c.moveTo( x + nx * w, y + ny * w ); c.lineTo( x + dx * l, y + dy * l ); c.lineTo( x - nx * w, y - ny * w );
		c.closePath(); c.fill();

	};
	// the frond's outline: wide near its base, to a point at its tip (t 0 base → 1 tip; half-width, px)
	const halfW = ( t ) => N * 0.46 * Math.pow( Math.sin( Math.PI * Math.min( 1, t * 1.05 + 0.08 ) ), 0.7 ) * ( 1 - t * 0.55 );
	// tufts: fans of short, thick needles, swept up the frond — dense inside, spiky at the edge
	for ( let k = 0; k < 150; k ++ ) {

		const t = Math.pow( r(), 0.85 ) * 0.92, w = halfW( t ) * ( r() * 2 - 1 ) * 0.85;
		const x = N / 2 + w, y = N - 14 - t * ( N - 40 );
		const n = 9 + Math.floor( r() * 6 ), l = ( 34 + r() * 26 ) * ( 1 - t * 0.35 ), lean = w / ( N * 0.46 ) * 0.9;
		for ( let q = 0; q < n; q ++ ) needle( x, y, lean + ( q / ( n - 1 ) - 0.5 ) * 2.4 + ( r() - 0.5 ) * 0.25, l * ( 0.75 + r() * 0.4 ), 5 );

	}

	// a tip
	for ( let q = 0; q < 7; q ++ ) needle( N / 2, 70, ( q / 6 - 0.5 ) * 1.2, 52, 5 );

	const tex = new THREE.CanvasTexture( cv );
	tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
	tex.anisotropy = 4;
	return tex;

}

export function pineTree( rand, height = 12.5 ) {

	const wood = [], cards = [];
	const H = height, y0 = 1.5; // the lowest branches
	tube( wood, [ new THREE.Vector3( 0, - 0.3, 0 ), new THREE.Vector3( ( rand() - 0.5 ) * 0.2, H * 0.5, ( rand() - 0.5 ) * 0.2 ), new THREE.Vector3( 0, H - 0.4, 0 ) ],
		( t ) => ( 0.36 - 0.31 * t ) * ( 1 + 0.6 * Math.pow( Math.max( 0, 1 - t / 0.08 ), 2 ) ), 8, 0.5 );
	const radiusAt = ( y ) => 0.3 + 2.9 * Math.pow( Math.max( 0, 1 - ( y - y0 ) / ( H - y0 ) ), 0.8 );
	const card = ( p, dir, side, len, wid ) => {

		// a quad from p along dir (v 0 → 1), wid across along side
		const a = p.clone().addScaledVector( side, - wid / 2 ), b = p.clone().addScaledVector( side, wid / 2 );
		const c2 = b.clone().addScaledVector( dir, len ), d = a.clone().addScaledVector( dir, len );
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( [ a, b, c2, d ].flatMap( ( v ) => [ v.x, v.y, v.z ] ), 3 ) );
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( new Array( 12 ).fill( 0 ), 3 ) );
		g.setAttribute( 'uv', new THREE.Float32BufferAttribute( [ 0, 0, 1, 0, 1, 1, 0, 1 ], 2 ) );
		g.setIndex( [ 0, 1, 2, 0, 2, 3 ] );
		cards.push( g );

	};
	const up = new THREE.Vector3( 0, 1, 0 ), out = new THREE.Vector3(), dir = new THREE.Vector3(), side = new THREE.Vector3(), p = new THREE.Vector3();
	let turn = rand() * Math.PI * 2;
	for ( let y = y0; y < H - 1.2; y += 0.6 + rand() * 0.15 ) {

		const R = radiusAt( y ), f = ( y - y0 ) / ( H - y0 ), n = Math.max( 3, Math.round( 6 - f * 3 ) );
		turn += 2.4;
		for ( let b = 0; b < n; b ++ ) {

			const az = turn + b / n * Math.PI * 2 + ( rand() - 0.5 ) * 0.5;
			out.set( Math.cos( az ), 0, Math.sin( az ) );
			// a branch out and down (more droop low on the tree), sprigs along it from near the trunk to the tip
			const droop = 0.35 + 0.35 * ( 1 - f ) + rand() * 0.15, L = R * ( 0.85 + rand() * 0.25 );
			const steps = Math.max( 1, Math.round( L / 0.95 ) );
			for ( let k = 0; k < steps; k ++ ) {

				const t = ( k + 0.1 ) / steps, len = Math.min( 2.4, 1.3 + L / steps * 0.6 ) * ( 1 - f * 0.3 );
				p.copy( out ).multiplyScalar( 0.1 + L * t ).setY( y - droop * L * t * t );
				dir.copy( out ).addScaledVector( up, - droop * ( 0.5 + t ) ).normalize();
				// two sprigs crossed along the branch, each rolled off flat (the crown has body from any side)
				for ( const roll of [ - 0.55, 0.55 ] ) {

					side.crossVectors( dir, up ).normalize().applyAxisAngle( dir, roll + ( rand() - 0.5 ) * 0.5 );
					card( p.clone().addScaledVector( dir, - len * 0.3 ), dir.clone(), side.clone(), len, len * 0.95 );

				}

			}

		}

	}

	// the top: a few sprigs standing up round the leader
	for ( let k = 0; k < 4; k ++ ) {

		const az = k / 4 * Math.PI * 2 + rand();
		out.set( Math.cos( az ), 0, Math.sin( az ) );
		dir.set( out.x * 0.25, 1, out.z * 0.25 ).normalize();
		side.crossVectors( dir, out ).normalize();
		card( new THREE.Vector3( out.x * 0.1, H - 1.9, out.z * 0.1 ), dir.clone(), side.clone(), 1.9, 1.1 );

	}

	const leaves = mergeGeometries( cards );
	softNormals( leaves, { cell: 1.1, local: 0.35, crown: 0.8, lift: 0.2 } );
	return { wood: mergeGeometries( wood ), leaves: twoSided( leaves ), shadow: shrinkWrap( leaves ), height: H };

}
