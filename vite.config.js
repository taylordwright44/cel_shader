import { defineConfig } from 'vite';

// pre-bundle the three entry points up front (one discovered late makes a long-running dev server answer
// 504 "Outdated Optimize Dep")
export default defineConfig( {
	build: { target: 'esnext' },
	optimizeDeps: { include: [ 'three', 'three/webgpu', 'three/tsl', 'three/addons/utils/BufferGeometryUtils.js', 'three/addons/utils/MeshletGeometryUtils.js', 'three/addons/pipelines/MeshletDrawingPipeline.js' ] },
	server: { port: 5173 }
} );
