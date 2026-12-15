// a rock: an icosphere displaced by a function of its direction
import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

export function createRockGeometry( radius, detail, displace ) {

	let geometry = new THREE.IcosahedronGeometry( 1, detail );
	geometry.deleteAttribute( 'normal' );
	geometry.deleteAttribute( 'uv' );
	geometry = mergeVertices( geometry );

	const pos = geometry.attributes.position;

	for ( let i = 0; i < pos.count; i ++ ) {

		const x = pos.getX( i ), y = pos.getY( i ), z = pos.getZ( i );
		const r = radius * ( 1 + displace( x, y, z ) );
		pos.setXYZ( i, x * r, y * r, z * r );

	}

	geometry.computeVertexNormals();
	geometry.computeBoundingSphere();
	geometry.computeBoundingBox();

	return geometry;

}
