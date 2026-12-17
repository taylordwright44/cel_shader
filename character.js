// The player's character: a VRM avatar (models/player.vrm, MToon toon materials through three-vrm's WebGPU
// MToonNodeMaterial), animated procedurally on its normalized humanoid bones — no animation files: idle (breathing,
// a slight sway), a walk and a run cycle driven by the distance travelled (the feet don't slide), a jump / fall pose,
// a flying pose, swimming (a crawl, treading water still), a crouch, a dodge roll, punches and a block; hair and skirt by the model's spring bones; she blinks now and then.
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
import { enhanceShading } from './toonshade.js';
import { HERO_LAYER, HERO_SHADOW_LAYER } from './herolight.js';
import { uniform, positionWorld, mrt, vec4, normalView } from 'three/tsl';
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

async function loadVRM( url, renderer ) {

	const loader = new GLTFLoader();
	if ( renderer ) loader.setKTX2Loader( ktx2 ??= new KTX2Loader().setTranscoderPath( DECODERS + 'basis/' ).detectSupport( renderer ) );
	loader.register( ( parser ) => new VRMLoaderPlugin( parser, { mtoonMaterialPlugin: new MToonMaterialLoaderPlugin( parser, { materialType: MToonNodeMaterial } ) } ) );
	const gltf = await loader.loadAsync( url );
	const vrm = gltf.userData.vrm;
	VRMUtils.removeUnnecessaryVertices( gltf.scene );
	VRMUtils.combineSkeletons( gltf.scene );
	VRMUtils.rotateVRM0( vrm ); // (a VRM 0.x faces −Z: turned to +Z like a 1.0)
	return vrm;

}

// VRoid's hair mesh (material Hair_NN_HAIR; not HairBack, the scalp cap on the body)
const HAIR = /(^|_)Hair_\d+_HAIR/;

/**
 * Another VRoid model's hair onto this one (a hair part: `donor`, a VRM URL). VRoid characters share bone names, so
 * the hair is bound to this model's bones by name; its own bones (J_Sec_Hair…) are added under this head. The bones'
 * own axes may differ between the files (a model that went through Blender has them turned), so everything is placed
 * by world rest transforms: the hair stands as it stood on the donor, moved by the difference of the heads' positions
 * (both stand upright in the rest pose). Its springs come along, with the colliders they hit (on the same-named
 * bones here). The model's own hair meshes are removed (the scalp cap stays).
 */
async function graftHair( vrm, donorUrl, renderer ) {

	const donor = await loadVRM( donorUrl, renderer );
	if ( ( donor.meta?.metaVersion === '0' ) !== ( vrm.meta?.metaVersion === '0' ) ) { console.warn( 'hair: VRM 0.x and 1.0 mixed, skipped' ); return; }
	const isHair = ( o ) => o.isSkinnedMesh && HAIR.test( [].concat( o.material )[ 0 ].name );
	const hairs = [], own = [];
	donor.scene.traverse( ( o ) => { if ( isHair( o ) ) hairs.push( o ); } );
	vrm.scene.traverse( ( o ) => { if ( isHair( o ) ) own.push( o ); } );
	for ( const o of own ) o.removeFromParent();
	donor.scene.updateMatrixWorld( true );
	vrm.scene.updateMatrixWorld( true );

	// donor world → this model's world: the heads' offset
	const head = ( r ) => r.scene.getObjectByName( 'J_Bip_C_Head' ) ?? r.humanoid.getRawBoneNode( 'head' );
	const hd = head( donor ), hv = head( vrm );
	if ( ! hd || ! hv ) { console.warn( 'hair: no head bone' ); return; }
	const T = new THREE.Matrix4().makeTranslation( hv.getWorldPosition( new THREE.Vector3() ).sub( hd.getWorldPosition( new THREE.Vector3() ) ) );
	// a donor object's world rest transform here
	const restHere = ( o ) => T.clone().multiply( o.matrixWorld );
	// o (an Object3D) placed under `parent` at world transform W
	const placeAt = ( o, parent, W ) => {

		parent.add( o );
		new THREE.Matrix4().copy( parent.matrixWorld ).invert().multiply( W ).decompose( o.position, o.quaternion, o.scale );
		o.updateMatrixWorld( true );

	};

	const map = new Map(); // donor bone → this model's
	const mapBone = ( b ) => {

		if ( ! b || b === donor.scene ) return vrm.scene;
		if ( map.has( b ) ) return map.get( b );
		let m = vrm.scene.getObjectByName( b.name );
		if ( ! m ) {

			m = new THREE.Bone();
			m.name = b.name;
			placeAt( m, mapBone( b.parent ), restHere( b ) );

		}

		map.set( b, m );
		return m;

	};

	for ( const h of hairs ) {

		// only the bones the hair is weighted to (and their parents): not the donor's clothes'
		const idx = h.geometry.attributes.skinIndex, w = h.geometry.attributes.skinWeight, used = new Set();
		for ( let i = 0; i < idx.count; i ++ ) for ( let k = 0; k < 4; k ++ ) if ( w.getComponent( i, k ) > 0 ) used.add( idx.getComponent( i, k ) );
		const bones = [], inverses = [];
		h.skeleton.bones.forEach( ( b, i ) => {

			if ( ! used.has( i ) ) { bones.push( new THREE.Bone() ); inverses.push( new THREE.Matrix4() ); return; }
			const m = mapBone( b );
			bones.push( m );
			// at rest: m's world × this = T × (the donor's rest skinning for this bone)
			inverses.push( new THREE.Matrix4().copy( m.matrixWorld ).invert().multiply( restHere( b ) ).multiply( h.skeleton.boneInverses[ i ] ) );

		} );
		h.removeFromParent();
		vrm.scene.add( h );
		h.bind( new THREE.Skeleton( bones, inverses ), h.bindMatrix.clone() );

	}

	// the springs whose bones came along; their colliders onto the same-named bones here
	const sbm = vrm.springBoneManager, dsbm = donor.springBoneManager;
	if ( ! sbm || ! dsbm ) return;
	const groups = new Map();
	const mapGroup = ( g ) => {

		if ( ! groups.has( g ) ) groups.set( g, { name: g.name, colliders: g.colliders.map( ( c ) => {

			const W = restHere( c );
			placeAt( c, mapBone( c.parent ), W ); // (the collider itself: an Object3D with its shape)
			return c;

		} ) } );
		return groups.get( g );

	};
	for ( const j of dsbm.joints ) {

		if ( ! map.has( j.bone ) || ! /hair/i.test( j.bone.name ) ) continue;
		sbm.addJoint( new VRMSpringBoneJoint( map.get( j.bone ), j.child ? mapBone( j.child ) : null, { ...j.settings }, j.colliderGroups.map( mapGroup ) ) );

	}

}

export async function loadCharacter( url, renderer, { light = null, lightsNode = null, toon = true, hair = null, chest = true } = {} ) {

	const vrm = await loadVRM( url, renderer );
	if ( hair ) await graftHair( vrm, hair, renderer );
	// no shadow of herself on herself: the shadow map's texels (~3.4 cm) are coarse next to her arms, hair and body, so
	// they'd shade her in blotches. Her materials look the shadow up half a metre toward the light (`light`, the sun
	// or the moon): along the light's direction, so the same texel, only the depth compared — what's nearer than
	// that (herself) no longer shadows her; trees, bridges, cliffs still do. She still casts her shadow on the world
	const toLight = uniform( new THREE.Vector3( 0, 1, 0 ) ), SELF = 0.5;
	const shadowAt = positionWorld.add( toLight.mul( SELF ) );
	// With `lightsNode` (herolight.js: her own key light, whose shadow map holds only the world) none of that is
	// needed: she's lit by it alone and kept on her own layer, out of its shadow map
	vrm.scene.traverse( ( o ) => {

		if ( lightsNode ) o.layers.set( HERO_LAYER );
		if ( ! o.isMesh ) return;
		o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
		for ( const m of [].concat( o.material ) ) {

			if ( lightsNode ) m.lightsNode = lightsNode; else m.receivedShadowPositionNode = shadowAt;

		}

	} );

	// the face's clean shadow edge, and the occlusion bias on the shadow line (toonshade.js): in the rest pose
	// VRoid 2.x exports the face skin with its shading shift far up (0.71: the face all but never in shadow, so it
	// reads flat and pale next to the body); the first character's had the body's (−0.05). The body's it is
	const mats = [];
	vrm.scene.traverse( ( o ) => { if ( o.isMesh ) mats.push( ...[].concat( o.material ) ); } );
	const bodySkin = mats.find( ( m ) => /Body_00_SKIN/.test( m.name ) && 'shadingShiftFactor' in m );
	if ( bodySkin ) for ( const m of mats ) if ( /Face_00_SKIN/.test( m.name ) && m.shadingShiftFactor > bodySkin.shadingShiftFactor ) m.shadingShiftFactor = bodySkin.shadingShiftFactor;
	// one toon look over every part (VRoid 2.x varies it: hair 0.8, body 0.95, face 0.91; and adds a matcap sheen
	// and a faint rim on the skin, a glossy 3D look against flat cel shading): a hard, even shadow edge, no sheen.
	// The skin's normal map goes too: its fine bumps, cut by a hard shadow edge, broke the light into cloudy islands
	// over the chest and arms (cel skin is smooth: the shapes come from the normals, toonshade.js)
	if ( toon ) for ( const m of mats ) {

		if ( ! ( 'shadingToonyFactor' in m ) ) continue;
		if ( /SKIN/.test( m.name ) ) m.normalMap = null;
		m.shadingToonyFactor = 0.95;
		m.matcapFactor?.setRGB( 0, 0, 0 );
		m.parametricRimColorFactor?.setRGB( 0, 0, 0 );

	}
	if ( toon ) enhanceShading( vrm );
	// the face's decals (eyes, lashes, eye lines, brows: see-through cards just over the skin). The normal target
	// isn't blended, so a card wrote its own normal over its whole rectangle, the empty part too: the outline pass's
	// crease test drew the card edges as lines round and under the eyes, and (with normal.w = 1 alone) the AO read
	// the cards as a dent round the eyes. So the empty part is cut (alphaTest) and the painted part kept out of the
	// outlines (main.js: normal.w = 1)
	vrm.scene.traverse( ( o ) => {

		if ( ! o.isMesh ) return;
		for ( const m of [].concat( o.material ) ) {

			if ( ! m.isNodeMaterial || ! m.transparent || ! /Eye|FaceBrow/.test( m.name ) || / \(Outline\)/.test( m.name ) ) continue;
			m.alphaTest = Math.max( m.alphaTest, 0.1 );
			m.mrtNode = mrt( { normal: vec4( normalView, 1 ) } );
			m.needsUpdate = true;

		}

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
		for ( const side of chest ? [ 'L', 'R' ] : [] ) { // (chest: false — no bounce, e.g. the boy, whose model has the bones too)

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
	// the fingers (where the model has them): curled into fists to fight
	const fingers = [];
	for ( const side of [ 'left', 'right' ] ) for ( const f of [ 'Index', 'Middle', 'Ring', 'Little' ] ) for ( const j of [ 'Proximal', 'Intermediate', 'Distal' ] ) {

		const b = bone( side + f + j );
		if ( b ) fingers.push( [ b, side === 'left' ? - 1 : 1 ] );

	}
	const thumbs = [];
	for ( const side of [ 'left', 'right' ] ) for ( const j of [ 'Proximal', 'Distal' ] ) { const b = bone( side + 'Thumb' + j ); if ( b ) thumbs.push( [ b, side === 'left' ? - 1 : 1 ] ); }

	// the pose state, eased between frames
	const s = { phase: 0, gait: 0, run: 0, air: 0, fly: 0, yaw: 0, breath: 0, blinkT: 2, blink: 0, lastX: null, lastZ: null,
		swim: 0, stroke: 0, swimMove: 0, crouch: 0, fight: 0, block: 0 };
	const v0 = vrm.meta?.metaVersion === '0', flip = v0 ? - 1 : 1, yaw0 = v0 ? Math.PI : 0;
	const R = ( b, x = 0, y = 0, z = 0 ) => { if ( b ) b.rotation.set( x * flip, y, z * flip ); };
	// toward a pose by w (0: as posed so far, 1: the pose): the moves are layered over the walk, run and the rest
	const P = ( b, w, x = 0, y = 0, z = 0 ) => {

		if ( ! b || w <= 1e-3 ) return;
		b.rotation.x += ( x * flip - b.rotation.x ) * w; b.rotation.y += ( y - b.rotation.y ) * w; b.rotation.z += ( z * flip - b.rotation.z ) * w;

	};
	const sstep = ( a, b, x ) => THREE.MathUtils.smoothstep( x, a, b );
	let thighL = 0.42, shinL = 0.42; // (measured from the model below)
	let height = 1; // (the whole model's scale: appearance.js)
	const pivot = new THREE.Vector3();

	/**
	 * Poses and places her. `p`: the player ({ x, y, z, vy, onGround, fly, swim, act }); act (main.js): { crouch,
	 * roll (s left), rollT, punch (s since it began, or < 0), punchT, side (±1: which fist), block }. `face`: the yaw
	 * to face when standing still (first person: where the camera looks), else she turns toward where she moves;
	 * `aim`: face it even moving (fighting).
	 */
	const update = ( dt, p, { face = null, aim = false } = {} ) => {

		dt = Math.max( dt, 1e-4 );
		const first = s.lastX === null || Math.hypot( p.x - s.lastX, p.z - s.lastZ ) > 5 || Math.abs( p.y - ( s.lastY ?? p.y ) ) > 5;
		s.lastY = p.y;
		const dx = s.lastX === null ? 0 : p.x - s.lastX, dz = s.lastZ === null ? 0 : p.z - s.lastZ;
		s.lastX = p.x; s.lastZ = p.z;
		let dist = Math.hypot( dx, dz );
		if ( dist > 5 ) dist = 0; // (a teleport)
		const speed = dist / dt;

		// facing: toward the motion, or the given yaw
		const a = p.act ?? {};
		const rolling = a.roll > 0;
		if ( aim && face !== null && ! rolling ) s.yaw = angleDamp( s.yaw, face, 16, dt );
		else if ( dist > 1e-4 && speed > 0.3 ) s.yaw = angleDamp( s.yaw, Math.atan2( dx, dz ), rolling ? 30 : 12, dt );
		else if ( face !== null ) s.yaw = angleDamp( s.yaw, face, 12, dt );

		const swim = !! p.swim && ! p.fly;
		const ground = p.onGround && ! p.fly && ! swim;
		s.gait = damp( s.gait, ground ? THREE.MathUtils.smoothstep( speed, 0.2, 2.5 ) : 0, 10, dt );
		s.run = damp( s.run, THREE.MathUtils.smoothstep( speed, 5, 9 ), 6, dt );
		s.air = damp( s.air, ! ground && ! p.fly && ! swim ? 1 : 0, 12, dt );
		s.swim = damp( s.swim, swim ? 1 : 0, 5, dt );
		s.swimMove = damp( s.swimMove, swim ? sstep( 0.3, 1.8, speed ) : 0, 4, dt );
		s.stroke += dt * ( 2.2 + s.swimMove * 2.4 );
		s.crouch = damp( s.crouch, a.crouch ? 1 : 0, 12, dt );
		const punching = a.punch >= 0;
		s.fight = damp( s.fight, punching || a.block ? 1 : 0, punching ? 30 : 8, dt );
		s.block = damp( s.block, a.block ? 1 : 0, 18, dt );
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

		// ---- the moves, layered over the above
		// crouch: thighs forward, knees bent so the feet stay under her; the hips drop by what the bent legs lose
		const c = s.crouch;
		if ( c > 1e-3 ) {

			const t1 = 0.85 * c, t2 = 1.6 * c;
			for ( const [ up, lo, ft ] of [ [ B.leftUpperLeg, B.leftLowerLeg, B.leftFoot ], [ B.rightUpperLeg, B.rightLowerLeg, B.rightFoot ] ] ) {

				if ( up ) up.rotation.x -= t1 * flip;
				if ( lo ) lo.rotation.x += t2 * flip;
				if ( ft ) ft.rotation.x -= ( t2 - t1 ) * 0.9 * flip;

			}

			B.hips.position.y -= ( thighL * ( 1 - Math.cos( t1 ) ) + shinL * ( 1 - Math.cos( t2 - t1 ) ) );
			if ( B.spine ) B.spine.rotation.x += 0.45 * c * flip;
			if ( B.neck ) B.neck.rotation.x -= 0.2 * c * flip;

		}

		// swimming: level in the water (the whole body pitched, below), a front crawl moving — the arms round in
		// turn, a flutter kick — or treading water still: arms sculling, legs cycling, upright-ish
		const sw2 = s.swim;
		let pitch = 0, pivotH = 1.0;
		if ( sw2 > 1e-3 ) {

			const m = s.swimMove, k = s.stroke;
			const crawl = ( ph ) => - 1.5 - 1.5 * Math.cos( ph ); // the arm overhead (−3) to by the hip (0) and round
			P( B.leftUpperArm, sw2, crawl( k ) * m - 0.5 * ( 1 - m ), 0.25 * Math.sin( k * 2 ) * ( 1 - m ), - ( 0.25 * m + 0.75 * ( 1 - m ) ) );
			P( B.rightUpperArm, sw2, crawl( k + Math.PI ) * m - 0.5 * ( 1 - m ), - 0.25 * Math.sin( k * 2 ) * ( 1 - m ), 0.25 * m + 0.75 * ( 1 - m ) );
			P( B.leftLowerArm, sw2, 0, - 0.35 - 0.6 * ( 1 - m ), 0 ); P( B.rightLowerArm, sw2, 0, 0.35 + 0.6 * ( 1 - m ), 0 );
			const kick = Math.sin( k * 2.5 ) * ( 0.3 * m + 0.45 * ( 1 - m ) );
			P( B.leftUpperLeg, sw2, kick - 0.15 * ( 1 - m ), 0, 0 ); P( B.rightUpperLeg, sw2, - kick - 0.15 * ( 1 - m ), 0, 0 );
			P( B.leftLowerLeg, sw2, 0.25 + 0.25 * Math.max( 0, Math.cos( k * 2.5 ) ) + 0.5 * ( 1 - m ), 0, 0 );
			P( B.rightLowerLeg, sw2, 0.25 + 0.25 * Math.max( 0, - Math.cos( k * 2.5 ) ) + 0.5 * ( 1 - m ), 0, 0 );
			P( B.leftFoot, sw2, 0.5, 0, 0 ); P( B.rightFoot, sw2, 0.5, 0, 0 );
			P( B.spine, sw2, 0, Math.sin( k ) * 0.15 * m, 0 ); P( B.chest, sw2, 0, Math.sin( k ) * 0.1 * m, 0 );
			P( B.neck, sw2, - 0.45 * m - 0.1, 0, 0 ); P( B.head, sw2, - 0.4 * m - 0.05, 0, 0 );
			pitch += ( 1.25 * m + 0.3 * ( 1 - m ) ) * sw2;
			pivotH += 0.36 * sw2; // (her back at the surface: her head, shoulders and strokes out of the water)
			B.hips.position.y += ( hipsY - B.hips.position.y ) * sw2 + Math.sin( k * 2 ) * 0.02 * ( 1 - m ) * sw2; // (no stride bob)

		}

		// fighting: fists up (a guard) while punching or blocking; a block: both forearms up before the face; a
		// punch: one fist straight out (fast out, a moment held, back), the body turning into it
		const f = s.fight * ( 1 - sw2 );
		if ( f > 1e-3 ) {

			const bl = s.block;
			P( B.leftUpperArm, f, - 0.75 - 0.6 * bl, 0, - 0.95 + 0.55 * bl );
			P( B.rightUpperArm, f, - 0.75 - 0.6 * bl, 0, 0.95 - 0.55 * bl );
			P( B.leftLowerArm, f, 0, - 2.0 - 0.35 * bl, 0 ); P( B.rightLowerArm, f, 0, 2.0 + 0.35 * bl, 0 );
			P( B.leftHand, f, 0, 0, 0 ); P( B.rightHand, f, 0, 0, 0 );
			if ( B.spine ) B.spine.rotation.x += ( 0.08 + 0.1 * bl ) * f * flip;
			if ( B.neck ) B.neck.rotation.x -= 0.05 * bl * f * flip;
			if ( a.punch >= 0 ) {

				const t = a.punch / a.punchT;
				const w = sstep( 0, 0.32, t ) * ( 1 - sstep( 0.55, 1, t ) );
				const L = a.side < 0; // (her left fist)
				// (down from the T-pose first, z, then forward, x: the arm straight out before her at the shoulder)
				P( L ? B.leftUpperArm : B.rightUpperArm, w, - 1.5, 0, L ? - 1.45 : 1.45 );
				P( L ? B.leftLowerArm : B.rightLowerArm, w, 0, L ? - 0.08 : 0.08, 0 );
				const turn = ( L ? - 1 : 1 ) * 0.45 * w;
				if ( B.spine ) B.spine.rotation.y += turn * 0.55;
				if ( B.chest ) B.chest.rotation.y += turn * 0.45;
				if ( B.neck ) B.neck.rotation.y -= turn * 0.6;
				if ( B.spine ) B.spine.rotation.x += 0.1 * w * flip;

			}

		}

		// fists
		const fist = Math.max( s.fight * ( 1 - sw2 ), a.roll > 0 ? 1 : 0 );
		for ( const [ b, sg ] of fingers ) R( b, 0, 0, sg * 1.25 * fist );
		for ( const [ b, sg ] of thumbs ) R( b, 0.7 * fist, - sg * 0.5 * fist, sg * 0.3 * fist ); // (folded over the fingers)

		// the dodge roll: tucked (knees to the chest, chin down, arms round the shins), the whole body turning once
		// forward about her middle
		if ( a.roll > 0 ) {

			const t = 1 - a.roll / a.rollT;
			const k = sstep( 0, 0.18, t ) * ( 1 - sstep( 0.78, 1, t ) );
			P( B.leftUpperLeg, k, - 2.3, 0, 0 ); P( B.rightUpperLeg, k, - 2.3, 0, 0 );
			P( B.leftLowerLeg, k, 2.6, 0, 0 ); P( B.rightLowerLeg, k, 2.6, 0, 0 );
			P( B.spine, k, 0.6, 0, 0 ); P( B.chest, k, 0.35, 0, 0 ); P( B.neck, k, 0.4, 0, 0 ); P( B.head, k, 0.2, 0, 0 );
			P( B.leftUpperArm, k, - 1.0, 0, - 1.35 ); P( B.rightUpperArm, k, - 1.0, 0, 1.35 );
			P( B.leftLowerArm, k, 0, - 1.2, 0 ); P( B.rightLowerArm, k, 0, 1.2, 0 );
			const e = t < 0.5 ? 2 * t * t : 1 - 2 * ( 1 - t ) * ( 1 - t );
			pitch += Math.PI * 2 * THREE.MathUtils.clamp( ( e - 0.08 ) / 0.84, 0, 1 );
			pivotH = 0.55;
			B.hips.position.y -= 0.15 * k;

		}

		// blinking
		s.blinkT -= dt;
		if ( s.blinkT < 0 ) { s.blink = 1; s.blinkT = 2 + Math.random() * 4; }
		s.blink = Math.max( 0, s.blink - dt * 7 );
		vrm.expressionManager?.setValue( 'blink', Math.sin( Math.min( 1, s.blink ) * Math.PI ) );

		// pitched (swimming, rolling) about a point pivotH up her middle (her height scale too)
		pivotH *= height;
		vrm.scene.rotation.set( pitch * flip, s.yaw + yaw0, 0, 'YXZ' );
		pivot.set( 0, pivotH, 0 ).applyEuler( vrm.scene.rotation );
		vrm.scene.position.set( p.x - pivot.x, p.y + pivotH - pivot.y, p.z - pivot.z );
		physicsFrame.position.set( p.x, p.y * 0.5, p.z ); // (her ground motion cancelled; half of up and down kept: jumps, landings)
		physicsFrame.updateMatrixWorld();
		if ( first && sbm ) { vrm.humanoid.update(); vrm.scene.updateMatrixWorld( true ); sbm.reset(); } // (placed or teleported: the physics starts at rest)
		if ( light ) toLight.value.subVectors( light.position, light.target.position ).normalize();
		vrm.update( dt );

	};

	/** first person: only her shadow (layer 1: seen by the sun's shadow camera, not the main camera) */
	const setFirstPerson = ( on ) => vrm.scene.traverse( ( o ) => o.layers.set( lightsNode ? ( on ? HERO_SHADOW_LAYER : HERO_LAYER ) : ( on ? 1 : 0 ) ) );

	// her eyes' height (the camera in first person), from the rest pose
	vrm.scene.updateMatrixWorld( true );
	const eyeHeight = ( bone( 'leftEye' ) ?? B.head ).getWorldPosition( new THREE.Vector3() ).y + ( bone( 'leftEye' ) ? 0 : 0.08 );
	const wp = ( b ) => b.getWorldPosition( new THREE.Vector3() );
	if ( B.leftUpperLeg && B.leftLowerLeg && B.leftFoot ) { thighL = wp( B.leftUpperLeg ).distanceTo( wp( B.leftLowerLeg ) ); shinL = wp( B.leftLowerLeg ).distanceTo( wp( B.leftFoot ) ); }

	const dispose = () => { vrm.scene.removeFromParent(); VRMUtils.deepDispose( vrm.scene ); };

	/** her size (1: as made): the model scaled, feet on the ground; the eyes' height follows */
	const setHeight = ( k ) => { height = k; vrm.scene.scale.setScalar( k ); };

	return { vrm, chest, object: vrm.scene, update, dispose, setFirstPerson, get eyeHeight() { return eyeHeight * height; }, setHeight, meta: vrm.meta, setYaw: ( y ) => { s.yaw = y; }, get yaw() { return s.yaw; }, get state() { return s; } };

}
