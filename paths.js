// Where the game's files are served from. Vite's BASE_URL: '/' on the dev server; './' in a build (vite.config.js),
// relative to the page, so the build runs from any folder (e.g. https://<user>.github.io/<repo>/). The Draco and
// Basis (KTX2) decoders come from three's package on the dev server; a build copies them to libs/.
export const BASE = import.meta.env.BASE_URL;
export const DECODERS = import.meta.env.DEV ? BASE + 'node_modules/three/examples/jsm/libs/' : BASE + 'libs/';
