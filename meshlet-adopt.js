// Hands meshlets built in a worker (gen-worker.js: createMeshlets() there) to three's MeshletDrawingPipeline.
//
// PRIVATE API: the pipeline keeps each geometry's cluster data in `pipeline._clusters` (a WeakMap, geometry → the
// object createMeshlets() returns) and builds what's missing itself, one geometry per frame. The object is rebuilt
// here exactly as MeshletGeometryUtils.createMeshlets() (three r187) returns it, from the raw arrays the worker sent.
// A three update that changes that object breaks this file first.

import { StorageBufferAttribute, Vector3, Vector4, Sphere, Box3 } from 'three/webgpu';
import { vec2, storage, uniform, uniformArray } from 'three/tsl';

const swizzle = ( node, itemSize ) => itemSize === 1 ? node.x : itemSize === 2 ? node.xy : itemSize === 3 ? node.xyz : node;

export function adoptClusters( pipeline, geometry, r ) {

	const vertexCount = r.vertexArray.length / 4 / r.stride;
	const totalTriangles = r.indexArray.length / 3;
	const vertexBuffer = storage( new StorageBufferAttribute( r.vertexArray, 4 ), 'vec4', vertexCount * r.stride ).toReadOnly();
	const strideNode = uniform( r.stride, 'uint' );
	const element = ( vertex, offset ) => vertexBuffer.element( vertex.mul( strideNode ).add( offset ) );
	const chunkBuffer = storage( new StorageBufferAttribute( r.chunkArray, 4 ), 'vec4', r.chunkCount * 2 ).toReadOnly();
	const lodOffsets = r.lodOffsets.map( ( a ) => new Vector4( ...a ) );
	const attributes = new Map( r.attributeLayout );

	const clusters = {
		position: ( vertex ) => element( vertex, 0 ).xyz,
		normal: ( vertex ) => element( vertex, 1 ).xyz,
		uv: ( vertex ) => vec2( element( vertex, 0 ).w, element( vertex, 1 ).w ),
		hasAttribute: ( name ) => attributes.has( name ),
		attribute: ( name, vertex ) => swizzle( element( vertex, attributes.get( name ).offset ), attributes.get( name ).itemSize ),
		indexBuffer: storage( new StorageBufferAttribute( r.indexArray, 1 ), 'uint', totalTriangles * 3 ).toReadOnly(),
		chunkBounds: ( chunk ) => chunkBuffer.element( chunk.mul( 2 ) ),
		chunkCone: ( chunk ) => chunkBuffer.element( chunk.mul( 2 ).add( 1 ) ),
		chunkArray: r.chunkArray,
		chunkCount: r.chunkCount,
		lodOffsets: uniformArray( lodOffsets, 'vec4' ),
		lodOffsetValues: lodOffsets,
		lodTriangleEnds: r.lodTriangleEnds,
		lodCount: r.lodCount,
		maxChunks: r.maxChunks,
		instancedAttributes: r.instancedAttributes,
		vertexArray: r.vertexArray,
		stride: r.stride,
		indexArray: r.indexArray,
		attributeLayout: attributes,
		layoutKey: r.layoutKey,
		geometry,
		boundingSphere: new Sphere( new Vector3( r.bs[ 0 ], r.bs[ 1 ], r.bs[ 2 ] ), r.bs[ 3 ] ),
		boundingBox: new Box3( new Vector3( r.bb[ 0 ], r.bb[ 1 ], r.bb[ 2 ] ), new Vector3( r.bb[ 3 ], r.bb[ 4 ], r.bb[ 5 ] ) )
	};
	pipeline._clusters.set( geometry, clusters );

}
