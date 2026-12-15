// Richer toon shading for a VRoid character, made at load from its own meshes (no painted maps), the light still the
// live sun or moon:
// - the face: its normals replaced (mostly) by an ellipsoid's around the head, so the sun lays one clean shadow edge
//   across it — cheek to nose — instead of the real face's blotches (the anime face; the usual hand-made version
//   is a face shadow map or edited normals)
// - shadow bias: an occlusion value per vertex — rays marched through a coarse voxel copy of the whole character —
//   added to MToon's shading shift: creases, under the chin, under the bangs and the arms, the folds of the clothes
//   fall into shadow first, open surfaces last (what the painted "shadow tendency" maps of anime game characters do)
//
// Bind-pose geometry, once; costs nothing per frame but one vertex attribute.

import * as THREE from 'three/webgpu';
import { attribute, float, texture, uv, uniform, vec4, cameraViewMatrix } from 'three/tsl';

const SKIP = /EyeIris|EyeWhite|EyeHighlight|FaceEyeline|FaceBrow|FaceMouth|Face_00|\(Outline\)/; // (the face: its own normals, below — the occlusion bias faded the mouth)

/**
 * @param {Object} vrm — three-vrm's VRM (its scene's world matrices current, in its rest pose)
 * @param {Object} [o]
 * @param {number} [o.strength=0.55] — how far the occlusion shifts the shadow line (MToon's shading shift units)
 * @param {number} [o.face=0.8] — how much of the face normal is the ellipsoid's
 */
export function enhanceShading( vrm, { strength = 0.55, face = 0.8 } = {} ) {

	vrm.scene.updateMatrixWorld( true );
	const meshes = [];
	vrm.scene.traverse( ( o ) => { if ( o.isMesh && o.geometry.attributes.position && o.geometry.attributes.normal ) meshes.push( o ); } );
	const matName = ( o ) => [].concat( o.material )[ 0 ]?.name ?? '';

	// ---- the voxel copy: every triangle's surface, sampled into a grid over the character (2 cm cells)
	const box = new THREE.Box3();
	for ( const o of meshes ) box.expandByObject( o );
	const CELL = 0.02, min = box.min.clone().subScalar( 0.1 ), size = box.getSize( new THREE.Vector3() ).addScalar( 0.2 );
	const NX = Math.ceil( size.x / CELL ), NY = Math.ceil( size.y / CELL ), NZ = Math.ceil( size.z / CELL );
	const grid = new Uint8Array( NX * NY * NZ );
	const cellOf = ( x, y, z ) => {

		const i = Math.floor( ( x - min.x ) / CELL ), j = Math.floor( ( y - min.y ) / CELL ), k = Math.floor( ( z - min.z ) / CELL );
		return i < 0 || j < 0 || k < 0 || i >= NX || j >= NY || k >= NZ ? - 1 : ( k * NY + j ) * NX + i;

	};
	const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
	const worldPos = ( o ) => {

		const pos = o.geometry.attributes.position, out = new Float32Array( pos.count * 3 );
		for ( let i = 0; i < pos.count; i ++ ) { p.fromBufferAttribute( pos, i ).applyMatrix4( o.matrixWorld ); p.toArray( out, i * 3 ); }
		return out;

	};
	const W = new Map( meshes.map( ( o ) => [ o, worldPos( o ) ] ) );
	for ( const o of meshes ) {

		if ( /Eye|FaceEyeline|FaceBrow|FaceMouth/.test( matName( o ) ) ) continue; // (decals over the face)
		const P = W.get( o ), idx = o.geometry.index;
		const tri = ( t ) => ( idx ? idx.getX( t ) : t );
		const n = idx ? idx.count : P.length / 3;
		for ( let t = 0; t < n; t += 3 ) {

			a.fromArray( P, tri( t ) * 3 ); b.fromArray( P, tri( t + 1 ) * 3 ); c.fromArray( P, tri( t + 2 ) * 3 );
			const steps = Math.max( 1, Math.ceil( Math.max( a.distanceTo( b ), b.distanceTo( c ), c.distanceTo( a ) ) / ( CELL * 0.7 ) ) );
			for ( let u = 0; u <= steps; u ++ ) for ( let v = 0; v <= steps - u; v ++ ) {

				const w = steps - u - v;
				p.set( 0, 0, 0 ).addScaledVector( a, u / steps ).addScaledVector( b, v / steps ).addScaledVector( c, w / steps );
				const k = cellOf( p.x, p.y, p.z );
				if ( k >= 0 ) grid[ k ] = 1;

			}

		}

	}

	// ---- occlusion per vertex: rays over the hemisphere about the normal, marched from just off the surface
	const DIRS = [];
	for ( let i = 0; i < 24; i ++ ) {

		// a spiral over the sphere; the ones behind the normal are dropped per vertex
		const y = 1 - ( i + 0.5 ) / 24 * 2, r = Math.sqrt( 1 - y * y ), ph = i * 2.39996;
		DIRS.push( new THREE.Vector3( Math.cos( ph ) * r, y, Math.sin( ph ) * r ) );

	}

	const STEPS = 10, REACH = 0.32; // (m: creases and nearby limbs, not the whole body)
	const N = new THREE.Vector3(), nm = new THREE.Matrix3();
	for ( const o of meshes ) {

		const mats = [].concat( o.material );
		if ( mats.every( ( m ) => SKIP.test( m.name ) || ! m.isNodeMaterial ) ) continue;
		const P = W.get( o ), nrm = o.geometry.attributes.normal, count = nrm.count;
		nm.getNormalMatrix( o.matrixWorld );
		const ao = new Float32Array( count );
		for ( let v = 0; v < count; v ++ ) {

			N.fromBufferAttribute( nrm, v ).applyMatrix3( nm ).normalize();
			let open = 0, total = 0;
			for ( const d of DIRS ) {

				const cos = d.dot( N );
				if ( cos <= 0.05 ) continue;
				let hit = 0;
				for ( let s = 1; s <= STEPS; s ++ ) {

					const t = CELL * 2.2 + ( REACH - CELL * 2.2 ) * ( s / STEPS ) ** 1.5;
					const k = cellOf( P[ v * 3 ] + d.x * t, P[ v * 3 + 1 ] + d.y * t, P[ v * 3 + 2 ] + d.z * t );
					if ( k >= 0 && grid[ k ] ) { hit = 1 - ( s - 1 ) / STEPS * 0.5; break; } // (nearer: darker)

				}

				open += ( 1 - hit ) * cos; total += cos;

			}

			ao[ v ] = total > 0 ? open / total : 1;

		}

		o.geometry.setAttribute( 'toonOcclusion', new THREE.BufferAttribute( ao, 1 ) );
		for ( const m of mats ) {

			if ( SKIP.test( m.name ) || ! m.isNodeMaterial || m.shadingShiftNode ) continue;
			let shift = float( m.shadingShiftFactor ?? 0 );
			if ( m.shadingShiftTexture ) shift = shift.add( texture( m.shadingShiftTexture, uv() ).r.mul( m.shadingShiftTextureScale ?? 1 ) );
			// (open: ~0.7–1 → little shift; a crease or under the chin: well into shadow)
			m.shadingShiftNode = shift.sub( float( 1 ).sub( attribute( 'toonOcclusion', 'float' ) ).mul( strength * 1.6 ) );
			m.needsUpdate = true;

		}

	}

	// ---- the face: its lighting normals mostly the head's ellipsoid. In their own attribute, turned with the head
	// bone (the face is rigid on it) into view space as the materials' normalNode — the geometry's own normals stay
	// for the outline, which is pushed out along them (reshaped, the face's outline shell covered the eyes)
	const head = vrm.humanoid.getRawBoneNode( 'head' ), eye = vrm.humanoid.getRawBoneNode( 'leftEye' );
	let skeleton = null;
	for ( const o of meshes ) if ( o.isSkinnedMesh ) { skeleton = o.skeleton; break; }
	const hi = skeleton ? skeleton.bones.indexOf( head ) : - 1;
	if ( head && hi >= 0 ) {

		const hp = head.getWorldPosition( new THREE.Vector3() );
		const ey = eye ? eye.getWorldPosition( new THREE.Vector3() ).y : hp.y + 0.07;
		// the ellipsoid's centre: level with the eyes, set back into the head; taller than wide, shallower than wide
		const C = new THREE.Vector3( hp.x, ey - 0.01, hp.z - 0.015 ), R = new THREE.Vector3( 1, 1.15, 0.85 );
		// the mouth: its own normals kept about it (its line reads partly by the crease's shading), blending out
		const mouthMesh = meshes.find( ( o ) => /FaceMouth/.test( matName( o ) ) );
		const mouth = mouthMesh ? new THREE.Box3().setFromBufferAttribute( new THREE.BufferAttribute( W.get( mouthMesh ), 3 ) ) : null;
		const mouthC = mouth?.getCenter( new THREE.Vector3() ), mouthR = mouth ? Math.max( 0.02, mouth.getSize( new THREE.Vector3() ).x * 0.75 ) : 0;
		const faceMeshes = meshes.filter( ( o ) => o.isSkinnedMesh && /SKIN|FaceBrow|FaceEyeline/.test( matName( o ) ) && /^Face/.test( o.name ) ); // (the mouth keeps its own: reshaped it faded)
		// mesh space → world for what rides on the head: the head bone × its inverse bind × the mesh's bind matrix
		const m4 = new THREE.Matrix4(), uHead = uniform( new THREE.Matrix3() ).onObjectUpdate( () => {

			m4.multiplyMatrices( head.matrixWorld, skeleton.boneInverses[ hi ] ).multiply( faceMeshes[ 0 ].bindMatrix );
			return uHead.value.setFromMatrix4( m4 );

		} );
		for ( const o of faceMeshes ) {

			const P = W.get( o ), nrm = o.geometry.attributes.normal, inv = new THREE.Matrix3().getNormalMatrix( new THREE.Matrix4().copy( o.matrixWorld ).invert() );
			const fn = new Float32Array( nrm.count * 3 );
			for ( let v = 0; v < nrm.count; v ++ ) {

				p.fromArray( P, v * 3 );
				N.fromBufferAttribute( nrm, v );
				let k = p.y > C.y - 0.13 ? face : 0; // (below: the neck's own)
				if ( mouth ) k *= THREE.MathUtils.smoothstep( Math.hypot( ( p.x - mouthC.x ) / mouthR, ( p.y - mouthC.y ) / ( mouthR * 0.7 ) ), 0.6, 1.6 );
				if ( k > 0 ) N.lerp( p.clone().sub( C ).divide( R ).divide( R ).normalize().applyMatrix3( inv ).normalize(), k ).normalize();
				N.toArray( fn, v * 3 );

			}

			o.geometry.setAttribute( 'faceNormal', new THREE.BufferAttribute( fn, 3 ) );
			for ( const m of [].concat( o.material ) ) {

				if ( m.isOutline || / \(Outline\)/.test( m.name ) || ! m.isNodeMaterial ) continue;
				m.normalNode = cameraViewMatrix.mul( vec4( uHead.mul( attribute( 'faceNormal', 'vec3' ) ), 0 ) ).xyz.normalize();
				m.needsUpdate = true;

			}

		}

	}

}
