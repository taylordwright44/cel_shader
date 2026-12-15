import { defineConfig } from 'vite';
import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = import.meta.dirname;

// a build is a static site (GitHub Pages): the assets the game fetches at runtime by path (models, textures,
// music) and three's Draco and Basis decoders (the dev server serves them from node_modules) are copied next to it
const copyAssets = {
	name: 'copy-runtime-assets',
	apply: 'build',
	closeBundle() {

		const out = resolve( root, 'dist' );
		const skip = ( src ) => ! /\.(py|mjs|md)$/.test( src );
		for ( const dir of [ 'models', 'textures', 'audio' ] ) if ( existsSync( resolve( root, dir ) ) ) cpSync( resolve( root, dir ), resolve( out, dir ), { recursive: true, filter: skip } );
		for ( const lib of [ 'draco', 'basis' ] ) cpSync( resolve( root, 'node_modules/three/examples/jsm/libs', lib ), resolve( out, 'libs', lib ), { recursive: true } );

	}
};

export default defineConfig( {
	base: './', // relative: the build runs from any folder (https://<user>.github.io/<repo>/)
	plugins: [ copyAssets ],
	build: { target: 'esnext' },
	worker: { format: 'es' },
	// pre-bundle the three entry points up front (one discovered late makes a long-running dev server answer
	// 504 "Outdated Optimize Dep")
	optimizeDeps: { include: [ 'three', 'three/webgpu', 'three/tsl', 'three/addons/utils/BufferGeometryUtils.js', 'three/addons/utils/MeshletGeometryUtils.js', 'three/addons/pipelines/MeshletDrawingPipeline.js' ] },
	server: { port: 5173 }
} );
