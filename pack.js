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
