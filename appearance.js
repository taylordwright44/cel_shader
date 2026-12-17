// The character's look, changed at runtime on any VRoid-made VRM (character creator: creator.js):
// - colours: hair, skin, eyes, top, bottoms, shoes. Each material's texture is recoloured per channel by the ratio
//   of the chosen colour to the texture's own average (its smallest mip level, the transparent parts discounted):
//   the painted detail, shading and highlights stay, only the hue and depth move. Lit and shaded colours alike.
// - body: bones scaled in their own bind space (the skeleton's inverse bind matrices): what's skinned to a bone
//   widens about it, its child bones don't inherit it, and nothing shears when the joints bend. Clothes are skinned
//   to the same bones, so they follow. Build (arms, chest, shoulders, neck, legs), bust (the bust bones, where the
//   model has them), waist, hips, thighs; height scales the whole model (character.js keeps her feet and eyes right).
// - parts: the long hair shown or hidden (a mesh by material name; the scalp cap, HairBack, stays).
//
// look = { base: 'girl' | 'boy' (creator.js BASES); height, build, bust, waist, hips, thighs: numbers (0: as made); colours: { hair, skin, eyes, top, bottoms,
// shoes: '#rrggbb' or null (as made) }; hide: { hair: boolean } }

import * as THREE from 'three/webgpu';
import { texture, uv, vec2, vec3, vec4, max, min, mix, uniform } from 'three/tsl';

export const DEFAULT_LOOK = {
	base: 'girl', height: 0, build: 0, bust: 0, waist: 0, hips: 0, thighs: 0,
	colours: { hair: null, skin: null, eyes: null, top: null, bottoms: null, shoes: null },
	hide: { hair: false }
};

// which materials each colour and part is (VRoid's material names)
const GROUPS = {
	hair: /_HAIR/, skin: /_SKIN|FaceMouth/, eyes: /EyeIris/, top: /Tops_/, bottoms: /Bottoms_/, shoes: /Shoes_/
};
const PARTS = { hair: /(^|_)Hair_\d+_HAIR/ };

export function createAppearance( hero ) {

	const vrm = hero.vrm;

	// ---- colours: a node pair per textured material, driven by two uniforms (the colour, on or off)
	const recolour = {}; // group → [ { target, amount } ]
	for ( const g of Object.keys( GROUPS ) ) recolour[ g ] = [];
	vrm.scene.traverse( ( o ) => {

		if ( ! o.material ) return;
		for ( const m of [].concat( o.material ) ) {

			if ( ! m.isNodeMaterial || ! m.map || / \(Outline\)/.test( m.name ) || m.userData.recoloured ) continue;
			const group = Object.keys( GROUPS ).find( ( g ) => GROUPS[ g ].test( m.name ) );
			if ( ! group ) continue;
			const target = uniform( new THREE.Color( 1, 1, 1 ) ), amount = uniform( 0 );
			const ratio = ( avg ) => min( target.div( max( avg.rgb.div( max( avg.a, 0.02 ) ), vec3( 0.03 ) ) ), vec3( 8 ) );
			const shift = ( tex ) => {

				const avg = texture( tex, vec2( 0.5 ) ).level( 20 ); // (the 1 × 1 mip: the whole texture's average)
				return mix( vec3( 1 ), ratio( avg ), amount );

			};
			const map = texture( m.map, uv() );
			m.colorNode = vec4( uniform( m.color ).mul( map.rgb ).mul( shift( m.map ) ), map.a );
			if ( m.shadeMultiplyTexture ) {

				const sh = texture( m.shadeMultiplyTexture, uv() );
				m.shadeColorNode = uniform( m.shadeColorFactor ).mul( sh.rgb ).mul( shift( m.shadeMultiplyTexture ) );

			}

			m.userData.recoloured = true;
			m.needsUpdate = true;
			recolour[ group ].push( { target, amount } );

		}

	} );

	// ---- body: inverse bind matrices, scaled in each bone's own space
	let skeleton = null;
	vrm.scene.traverse( ( o ) => { if ( o.isSkinnedMesh && ! skeleton ) skeleton = o.skeleton; } );
	const bind = skeleton ? skeleton.boneInverses.map( ( m ) => m.clone() ) : [];
	const raw = ( n ) => vrm.humanoid.getRawBoneNode( n );
	const named = ( n ) => vrm.scene.getObjectByName( n );
	// a bone's direction to its child (its length axis), in its own space
	const along = ( b, child ) => ( child ? child.position.clone().normalize() : new THREE.Vector3( 0, 1, 0 ) );
	const I = new THREE.Matrix4();
	// scale across the bone (thickness, `across`), along it (`length`), or the same every way (`all`)
	const scaleMatrix = ( d, { across = 1, length = 1, all = 1, x = 1, z = 1 } ) => {

		// I + (across − 1)(I − d dᵀ) + (length − 1) d dᵀ, then x / z (sideways / front-back, for the torso)
		const e = [];
		for ( let i = 0; i < 3; i ++ ) for ( let j = 0; j < 3; j ++ ) {

			const dd = d.getComponent( i ) * d.getComponent( j ), id = i === j ? 1 : 0;
			e[ i * 3 + j ] = id + ( across - 1 ) * ( id - dd ) + ( length - 1 ) * dd;

		}

		const m = new THREE.Matrix4().set( e[ 0 ], e[ 1 ], e[ 2 ], 0, e[ 3 ], e[ 4 ], e[ 5 ], 0, e[ 6 ], e[ 7 ], e[ 8 ], 0, 0, 0, 0, 1 );
		return m.premultiply( new THREE.Matrix4().makeScale( x * all, all, z * all ) );

	};
	const limbs = [
		[ 'leftUpperArm', 'leftLowerArm' ], [ 'rightUpperArm', 'rightLowerArm' ], [ 'leftLowerArm', 'leftHand' ], [ 'rightLowerArm', 'rightHand' ],
		[ 'leftUpperLeg', 'leftLowerLeg' ], [ 'rightUpperLeg', 'rightLowerLeg' ], [ 'leftLowerLeg', 'leftFoot' ], [ 'rightLowerLeg', 'rightFoot' ]
	].map( ( [ a, b ] ) => [ a, raw( a ), along( raw( a ), raw( b ) ) ] ).filter( ( [ , b ] ) => b );
	// (none where the character has no chest bounce, hero.chest false: the boy's model has the bones too)
	const busts = hero.chest === false ? [] : [ 'J_Sec_L_Bust1', 'J_Sec_R_Bust1', 'J_Sec_L_Bust2', 'J_Sec_R_Bust2' ].map( named ).filter( Boolean );
	const up = new THREE.Vector3( 0, 1, 0 );

	const setBody = ( look ) => {

		if ( ! skeleton ) return;
		const want = new Map(); // bone → matrix
		const put = ( b, m ) => { if ( b ) want.set( b, want.has( b ) ? want.get( b ).multiply( m ) : m ); };
		const B = look.build, T = look.thighs, bust = busts.length ? look.bust : 0;
		for ( const [ name, b, d ] of limbs ) {

			const upper = /Upper/.test( name ), leg = /Leg/.test( name );
			// (the thighs only so far: shorts and skirts over them are weighted partly to the hips, and past ~1.15× the
			// legs come through them)
			const thick = leg ? ( upper ? Math.min( 1.15, 1 + B * 0.08 + T * 0.12 ) : 1 + B * 0.22 + T * 0.1 ) : 1 + B * ( upper ? 0.6 : 0.4 );
			put( b, scaleMatrix( d, { across: Math.max( 0.6, thick ) } ) );

		}

		put( raw( 'upperChest' ) ?? raw( 'chest' ), scaleMatrix( up, { x: 1 + B * 0.22, z: 1 + B * 0.14 + bust * 0.16 } ) ); // (a fuller bust under a loose top too)
		put( raw( 'chest' ), scaleMatrix( up, { x: 1 + B * 0.14 + look.waist * 0.06, z: 1 + B * 0.1 + bust * 0.06 } ) );
		put( raw( 'spine' ), scaleMatrix( up, { x: 1 + look.waist * 0.3 + B * 0.08, z: 1 + look.waist * 0.22 } ) );
		// (the hips widen with the thighs: shorts and skirts hang mostly from the hip bone, the legs under them mustn't poke out)
		put( raw( 'hips' ), scaleMatrix( up, { x: 1 + look.hips * 0.3 + B * 0.06 + T * 0.1, z: 1 + look.hips * 0.18 + B * 0.05 + T * 0.08 } ) );
		put( raw( 'neck' ), scaleMatrix( up, { across: 1 + B * 0.3 } ) );
		for ( const b of busts ) if ( /Bust1/.test( b.name ) ) put( b, scaleMatrix( up, { all: Math.max( 0.3, 1 + bust * 0.6 ) } ) );
		skeleton.bones.forEach( ( b, i ) => {

			skeleton.boneInverses[ i ].copy( bind[ i ] );
			if ( want.has( b ) ) skeleton.boneInverses[ i ].premultiply( want.get( b ) );

		} );

	};

	const parts = {};
	vrm.scene.traverse( ( o ) => {

		if ( ! o.isMesh || ! o.material ) return;
		const name = [].concat( o.material )[ 0 ].name;
		for ( const p of Object.keys( PARTS ) ) if ( PARTS[ p ].test( name ) ) ( parts[ p ] ??= [] ).push( o );

	} );

	/** what this model offers: colours, parts, whether it has bust bones */
	const offers = {
		colours: Object.keys( recolour ).filter( ( g ) => recolour[ g ].length ),
		parts: Object.keys( parts ),
		bust: busts.length > 0
	};

	const apply = ( look ) => {

		look = { ...DEFAULT_LOOK, ...look, colours: { ...DEFAULT_LOOK.colours, ...look?.colours }, hide: { ...DEFAULT_LOOK.hide, ...look?.hide } };
		for ( const [ g, list ] of Object.entries( recolour ) ) {

			const c = look.colours[ g ];
			for ( const u of list ) { u.amount.value = c ? 1 : 0; if ( c ) u.target.value.set( c ).convertSRGBToLinear(); }

		}

		setBody( look );
		hero.setHeight( 1 + look.height * 0.1 );
		for ( const [ p, list ] of Object.entries( parts ) ) for ( const o of list ) o.visible = ! look.hide[ p ];
		return look;

	};

	return { apply, offers };

}
