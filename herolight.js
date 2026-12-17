// The character's own key light: the sun (or the moon: whatever the scene's key light is) copied every frame, with
// a small sharp shadow map of its own around her, drawn from the world's casters only.
//
// Why: the scene's sun shadow map is 140 m across (3.4 cm texels, a 12 cm normal bias): right for trees on grass,
// far too coarse for a body: her chin, hair and chest shadowed each other in jagged blobs. Fighting-game toon
// characters take their self-shading from the light's angle (and painted / baked shadow tendencies: toonshade.js),
// not from a shadow map. So:
// - her materials are lit by this light and the sky fill only (material.lightsNode), never by the scene's sun;
// - this light's shadow camera sees layers 0 and 1 (the world and its shadow-only casters) but not hers (2, or 3 in
//   first person), so trees, rocks and bridges shadow her, crisply (2 mm texels), and she never shadows herself;
// - she still casts into the scene's sun shadow map (its camera sees her layers), so her shadow stays on the ground.

import * as THREE from 'three/webgpu';
import { lights } from 'three/tsl';

export const HERO_LAYER = 2, HERO_SHADOW_LAYER = 3; // (seen by the camera / only by the sun's shadow map: first person)

/**
 * @param {Object} o
 * @param {THREE.DirectionalLight} o.sun — the scene's key light (its colour, intensity and direction are copied)
 * @param {THREE.Light} [o.fill] — the sky fill (a hemisphere light), shared with the world
 * @param {number} [o.size=1024] — shadow map texels
 * @param {number} [o.reach=1.2] — m: the shadow map's half-width about her middle
 */
export function createHeroLight( { sun, fill = null, size = 1024, reach = 1.2 } ) {

	const key = new THREE.DirectionalLight();
	key.castShadow = true;
	key.shadow.mapSize.set( size, size );
	Object.assign( key.shadow.camera, { left: - reach, right: reach, top: reach, bottom: - reach, near: 0.5, far: 90 } );
	key.shadow.camera.updateProjectionMatrix();
	key.shadow.camera.layers.set( 0 );
	key.shadow.camera.layers.enable( 1 ); // the world and its shadow-only casters; not her (HERO_LAYER, HERO_SHADOW_LAYER)
	key.shadow.bias = - 0.0004;
	key.shadow.normalBias = 0.01;
	const node = lights( fill ? [ key, fill ] : [ key ] );

	// snapped to its texels in the light's view, so tree shadows don't crawl over her as she walks
	const view = new THREE.Matrix4(), inv = new THREE.Matrix4(), dir = new THREE.Vector3(), c = new THREE.Vector3();
	const texel = 2 * reach / size, DIST = 60;

	return {

		light: key,
		/** the lights her materials use (loadCharacter's `lightsNode`) */
		node,

		/** each frame, before the render: follow the key light, centred on her middle (a world position) */
		update( center ) {

			key.color.copy( sun.color );
			key.intensity = sun.intensity;
			dir.subVectors( sun.position, sun.target.position ).normalize();
			view.lookAt( new THREE.Vector3(), dir.clone().negate(), Math.abs( dir.y ) > 0.99 ? new THREE.Vector3( 0, 0, 1 ) : new THREE.Vector3( 0, 1, 0 ) );
			inv.copy( view ).invert();
			c.copy( center ).applyMatrix4( inv );
			c.x = Math.round( c.x / texel ) * texel; c.y = Math.round( c.y / texel ) * texel;
			c.applyMatrix4( view );
			key.target.position.copy( c );
			key.position.copy( c ).addScaledVector( dir, DIST );
			key.updateMatrixWorld();
			key.target.updateMatrixWorld();

		}

	};

}
