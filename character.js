// The player's character: a VRM avatar (models/player.vrm, MToon toon materials through three-vrm's WebGPU
// MToonNodeMaterial), animated procedurally on its normalized humanoid bones — no animation files: idle (breathing,
// a slight sway), a walk and a run cycle driven by the distance travelled (the feet don't slide), a jump / fall pose
// and a flying pose; hair and skirt by the model's spring bones; she blinks now and then.
//
// Normalized VRM 1.0 bones rest at identity, axes aligned with the model, which faces +Z (+X is her left). Signs below:
// a thigh or upper arm swings forward with a negative x rotation; a knee bends with a positive one; the spine leans
// forward with a positive one; the upper arms come down from the T-pose with −z (left) / +z (right).
// A VRM 0.x model faces −Z, its normalized bones too: three-vrm turns its scene half a turn (rotateVRM0), and
// its bone rotations about x and z flip sign (as three-vrm's Mixamo retargeting example does) — so any VRM, 0.x or
// 1.0, takes the same poses.

import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { DECODERS } from './paths.js';
import { uniform, positionWorld } from 'three/tsl';
import { VRMLoaderPlugin, MToonMaterialLoaderPlugin, VRMUtils, VRMSpringBoneJoint } from '@pixiv/three-vrm';
import { MToonNodeMaterial } from '@pixiv/three-vrm/nodes';

// Physics: the model's spring bones (VRMC_springBone: chains of bones in the hair and clothes, each tip a verlet
// particle pulled back to its rest direction (stiffness), slowed by drag, pulled down by gravity, pushed out of
// the body's collider spheres and capsules), retuned:
// - simulated relative to a frame that follows her across the ground (the joints' `center`): walking no longer
//   drags everything back as if into a headwind (the drag acts on world velocity); her turning, steps, jumps and
//   landings still swing it all
// - gravity on the hair (the model's is ~0: it streamed out level) and the shirt
// - her chest bones (J_Sec_*_Bust1/2, in the model but without springs) get springs: a damped bounce
export const PHYSICS = {
	hair: { gravityPower: 0.45, dragForce: 0.32 },
	clothes: { gravityPower: 0.2 },
	chest: { stiffness: 3.2, dragForce: 0.45, gravityPower: 0.04 }
};

const damp = ( a, b, rate, dt ) => a + ( b - a ) * ( 1 - Math.exp( - rate * dt ) );
const angleDamp = ( a, b, rate, dt ) => { const d = Math.atan2( Math.sin( b - a ), Math.cos( b - a ) ); return a + d * ( 1 - Math.exp( - rate * dt ) ); };

// KTX2 textures (KHR_texture_basisu: the shipped character's, models/README.md) are transcoded to the GPU's
// compressed format; one transcoder for every character loaded
let ktx2 = null;

export async function loadCharacter( url, renderer, { light = null } = {} ) {

	const loader = new GLTFLoader();
	if ( renderer ) loader.setKTX2Loader( ktx2 ??= new KTX2Loader().setTranscoderPath( DECODERS + 'basis/' ).detectSupport( renderer ) );
	loader.register( ( parser ) => new VRMLoaderPlugin( parser, { mtoonMaterialPlugin: new MToonMaterialLoaderPlugin( parser, { materialType: MToonNodeMaterial } ) } ) );
	const gltf = await loader.loadAsync( url );
	const vrm = gltf.userData.vrm;
	VRMUtils.removeUnnecessaryVertices( gltf.scene );
	VRMUtils.combineSkeletons( gltf.scene );
	VRMUtils.rotateVRM0( vrm ); // (a VRM 0.x faces −Z: turned to +Z like a 1.0)
	// no shadow of herself on herself: the shadow map's texels (~3.4 cm) are coarse next to her arms, hair and body, so
	// they'd shade her in blotches. Her materials look the shadow up half a metre toward the light (`light`, the sun
	// or the moon): along the light's direction, so the same texel, only the depth compared — what's nearer than
	// that (herself) no longer shadows her; trees, bridges, cliffs still do. She still casts her shadow on the world
	const toLight = uniform( new THREE.Vector3( 0, 1, 0 ) ), SELF = 0.5;
	const shadowAt = positionWorld.add( toLight.mul( SELF ) );
	vrm.scene.traverse( ( o ) => {

		if ( ! o.isMesh ) return;
		o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
		for ( const m of [].concat( o.material ) ) m.receivedShadowPositionNode = shadowAt;

	} );

	// physics (above): tune the model's springs, add the chest's, all in a frame that follows her over the ground
	const physicsFrame = new THREE.Object3D();
	const sbm = vrm.springBoneManager;
	if ( sbm ) {

		for ( const j of sbm.joints ) {

			const n = j.bone.name;
			if ( /hair/i.test( n ) ) { j.settings.gravityPower = Math.max( j.settings.gravityPower, PHYSICS.hair.gravityPower ); j.settings.dragForce = PHYSICS.hair.dragForce; }
			else if ( /tops|bottoms|skirt|coat|cloth/i.test( n ) ) j.settings.gravityPower = Math.max( j.settings.gravityPower, PHYSICS.clothes.gravityPower );

		}
		const has = ( b ) => [ ...sbm.joints ].some( ( j ) => j.bone === b );
		for ( const side of [ 'L', 'R' ] ) {

			const b1 = vrm.scene.getObjectByName( `J_Sec_${ side }_Bust1` ), b2 = vrm.scene.getObjectByName( `J_Sec_${ side }_Bust2` );
			if ( ! b1 || ! b2 || has( b1 ) ) continue;
			sbm.addJoint( new VRMSpringBoneJoint( b1, b2, { ...PHYSICS.chest, hitRadius: 0 } ) );
			sbm.addJoint( new VRMSpringBoneJoint( b2, null, { ...PHYSICS.chest, hitRadius: 0 } ) );

		}
		for ( const j of sbm.joints ) j.center = physicsFrame;
		sbm.setInitState(); // (the rest pose: as loaded, before any posing)

	}

	const bone = ( name ) => vrm.humanoid.getNormalizedBoneNode( name );
	const B = {};
	for ( const n of [ 'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot' ] ) B[ n ] = bone( n );
	const hipsY = B.hips.position.y;

	// the pose state, eased between frames
	const s = { phase: 0, gait: 0, run: 0, air: 0, fly: 0, yaw: 0, breath: 0, blinkT: 2, blink: 0, lastX: null, lastZ: null };
	const v0 = vrm.meta?.metaVersion === '0', flip = v0 ? - 1 : 1, yaw0 = v0 ? Math.PI : 0;
	const R = ( b, x = 0, y = 0, z = 0 ) => { if ( b ) b.rotation.set( x * flip, y, z * flip ); };

	/**
	 * Poses and places her. `p`: the player ({ x, y, z, vy, onGround, fly }); `face`: the yaw to face when standing
	 * still (first person: where the camera looks), else she turns toward where she moves.
	 */
	const update = ( dt, p, { face = null } = {} ) => {

		dt = Math.max( dt, 1e-4 );
		const first = s.lastX === null || Math.hypot( p.x - s.lastX, p.z - s.lastZ ) > 5 || Math.abs( p.y - ( s.lastY ?? p.y ) ) > 5;
		s.lastY = p.y;
		const dx = s.lastX === null ? 0 : p.x - s.lastX, dz = s.lastZ === null ? 0 : p.z - s.lastZ;
		s.lastX = p.x; s.lastZ = p.z;
		let dist = Math.hypot( dx, dz );
		if ( dist > 5 ) dist = 0; // (a teleport)
		const speed = dist / dt;

		// facing: toward the motion, or the given yaw
		if ( dist > 1e-4 && speed > 0.3 ) s.yaw = angleDamp( s.yaw, Math.atan2( dx, dz ), 12, dt );
		else if ( face !== null ) s.yaw = angleDamp( s.yaw, face, 12, dt );

		const ground = p.onGround && ! p.fly;
		s.gait = damp( s.gait, ground ? THREE.MathUtils.smoothstep( speed, 0.2, 2.5 ) : 0, 10, dt );
		s.run = damp( s.run, THREE.MathUtils.smoothstep( speed, 5, 9 ), 6, dt );
		s.air = damp( s.air, ! ground && ! p.fly ? 1 : 0, 12, dt );
		s.fly = damp( s.fly, p.fly ? 1 : 0, 6, dt );
		// stride: one full cycle (two steps) per ~1.5 m walking, ~2.6 m running
		s.phase += dist / ( 1.5 + s.run * 1.1 ) * Math.PI * 2;
		s.breath += dt * ( 1.6 + s.run * 2 );

		const ph = s.phase, g = s.gait, run = s.run, air = s.air, fly = s.fly;
		const sw = Math.sin( ph ), cw = Math.cos( ph );
		const breathe = Math.sin( s.breath ) * ( 1 - g );

		// legs: thighs swing (more running); the knee bends as the leg comes forward, the foot keeps flat
		const thigh = ( 0.45 + run * 0.35 ) * g;
		const legL = - sw * thigh, legR = sw * thigh;
		const kneeL = g * ( 0.15 + run * 0.5 + Math.max( 0, cw ) * ( 0.55 + run * 0.7 ) ), kneeR = g * ( 0.15 + run * 0.5 + Math.max( 0, - cw ) * ( 0.55 + run * 0.7 ) );
		// in the air: one knee up, the other back; flying: legs together, trailing
		const aL = - 0.7 * air - 0.15 * fly, aR = 0.25 * air - 0.1 * fly;
		R( B.leftUpperLeg, legL * ( 1 - air ) + aL, 0, 0 );
		R( B.rightUpperLeg, legR * ( 1 - air ) + aR, 0, 0 );
		R( B.leftLowerLeg, kneeL * ( 1 - air ) + 1.1 * air + 0.2 * fly, 0, 0 );
		R( B.rightLowerLeg, kneeR * ( 1 - air ) + 0.5 * air + 0.25 * fly, 0, 0 );
		R( B.leftFoot, - 0.25 * g * Math.max( 0, - cw ) - 0.2 * air + 0.4 * fly, 0, 0 );
		R( B.rightFoot, - 0.25 * g * Math.max( 0, cw ) - 0.2 * air + 0.4 * fly, 0, 0 );

		// arms: down from the T-pose; swing opposite the legs; elbows bent more running; up in the air; out flying
		const down = 1.2 - 0.35 * air - 0.9 * fly;
		const arm = ( 0.35 + run * 0.45 ) * g;
		R( B.leftUpperArm, sw * arm - 0.1 * fly, 0, - down + breathe * 0.02 );
		R( B.rightUpperArm, - sw * arm - 0.1 * fly, 0, down - breathe * 0.02 );
		const elbow = 0.25 + g * ( 0.25 + run * 0.9 ) + air * 0.6;
		R( B.leftLowerArm, 0, - elbow, 0 );
		R( B.rightLowerArm, 0, elbow, 0 );
		R( B.leftHand, 0, 0, - 0.1 ); R( B.rightHand, 0, 0, 0.1 );

		// body: lean into a run, a little twist against the stride, breathing, a slight idle sway; flying: horizontal-ish
		const lean = 0.06 * g + 0.22 * run * g + 0.1 * air + 1.1 * fly;
		R( B.spine, lean * 0.5 + breathe * 0.015, sw * 0.12 * g, Math.sin( s.breath * 0.5 ) * 0.015 * ( 1 - g ) );
		R( B.chest, lean * 0.3 + breathe * 0.02, sw * 0.08 * g, 0 );
		R( B.neck, - lean * 0.35 - 0.4 * fly * 0.5, - sw * 0.1 * g, 0 );
		R( B.head, - lean * 0.2 - 0.3 * fly * 0.5, - sw * 0.06 * g, 0 );
		R( B.hips, lean * 0.2, - sw * 0.1 * g, 0 );
		// the hips bob twice a cycle, lower when running
		B.hips.position.y = hipsY - ( 0.03 + 0.07 * run ) * g + Math.abs( cw ) * ( 0.03 + 0.04 * run ) * g + breathe * 0.004 - 0.05 * air;

		// blinking
		s.blinkT -= dt;
		if ( s.blinkT < 0 ) { s.blink = 1; s.blinkT = 2 + Math.random() * 4; }
		s.blink = Math.max( 0, s.blink - dt * 7 );
		vrm.expressionManager?.setValue( 'blink', Math.sin( Math.min( 1, s.blink ) * Math.PI ) );

		vrm.scene.position.set( p.x, p.y, p.z );
		vrm.scene.rotation.set( 0, s.yaw + yaw0, 0 );
		physicsFrame.position.set( p.x, p.y * 0.5, p.z ); // (her ground motion cancelled; half of up and down kept: jumps, landings)
		physicsFrame.updateMatrixWorld();
		if ( first && sbm ) { vrm.humanoid.update(); vrm.scene.updateMatrixWorld( true ); sbm.reset(); } // (placed or teleported: the physics starts at rest)
		if ( light ) toLight.value.subVectors( light.position, light.target.position ).normalize();
		vrm.update( dt );

	};

	/** first person: only her shadow (layer 1: seen by the sun's shadow camera, not the main camera) */
	const setFirstPerson = ( on ) => vrm.scene.traverse( ( o ) => o.layers.set( on ? 1 : 0 ) );

	// her eyes' height (the camera in first person), from the rest pose
	vrm.scene.updateMatrixWorld( true );
	const eyeHeight = ( bone( 'leftEye' ) ?? B.head ).getWorldPosition( new THREE.Vector3() ).y + ( bone( 'leftEye' ) ? 0 : 0.08 );

	const dispose = () => { vrm.scene.removeFromParent(); VRMUtils.deepDispose( vrm.scene ); };

	return { vrm, object: vrm.scene, update, dispose, setFirstPerson, eyeHeight, meta: vrm.meta, setYaw: ( y ) => { s.yaw = y; } };

}
