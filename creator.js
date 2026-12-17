// The character creator: a panel (right side) of body sliders, colours and parts for the player's character
// (appearance.js does the work). Opened from the menu or with B; the camera turns to face her while it's open
// (main.js). Changes apply at once and are kept in the browser (localStorage), restored at the next visit.

import { DEFAULT_LOOK } from './appearance.js';

const KEY = 'cel-forest.look';

export const loadLook = () => {

	try { return JSON.parse( localStorage.getItem( KEY ) ) ?? structuredClone( DEFAULT_LOOK ); } catch { return structuredClone( DEFAULT_LOOK ); }

};

const SLIDERS = [
	[ 'height', 'height' ], [ 'build', 'build (slim – muscular)' ], [ 'bust', 'bust' ], [ 'waist', 'waist' ], [ 'hips', 'hips' ], [ 'thighs', 'thighs' ]
];
// colour presets per group (null: as made)
const SWATCHES = {
	hair: [ '#2b1d16', '#5a3a24', '#8a5a32', '#c99a5b', '#e8d29a', '#b5462e', '#d8d8de', '#2f3f73', '#d87aa6' ],
	skin: [ '#ffe3d3', '#f7d0b6', '#e7b393', '#c98d68', '#9a6447', '#6b4330' ],
	eyes: [ '#5b3a24', '#3d6fb0', '#3f8a55', '#8a5ab8', '#b8423a', '#c9a23a', '#6b7380' ],
	top: [ '#f4f4f0', '#2c2c32', '#c0453b', '#3f6fb4', '#4f8a4a', '#e0b54a', '#d98bb0' ],
	bottoms: [ '#1c1c22', '#2f3f73', '#6b4a33', '#8a8f96', '#7a2f3a', '#f0eee6' ],
	shoes: [ '#1a1a1a', '#f4f4f0', '#7a4a2a', '#b33a3a', '#3f6fb4' ]
};
const PART_NAMES = { hair: 'long hair' };
// the bodies to start from (VRoid Studio's default girl and boy, models/README.md): file in models/, and a hair part
// (another VRoid model whose hair she wears: character.js graftHair)
export const BASES = {
	girl: { file: 'girl', hair: 'player' },
	boy: { file: 'boy', chest: false }
};

/**
 * @param {Object} o
 * @param {Object} o.appearance — appearance.js's { apply, offers }
 * @param {Function} [o.onClose]
 * @param {Function} [o.onBase] — (base name) → Promise: load that body (the look is applied to it by setAppearance)
 */
export function createCreator( { appearance, onClose = () => {}, onBase = null } ) {

	let look = appearance.apply( loadLook() );
	const save = () => { try { localStorage.setItem( KEY, JSON.stringify( look ) ); } catch { /* private mode */ } };
	const update = () => { look = appearance.apply( look ); save(); };
	let loading = false;

	const panel = document.createElement( 'div' );
	panel.id = 'creator';
	panel.hidden = true;
	for ( const t of [ 'click', 'pointerdown', 'keydown' ] ) panel.addEventListener( t, ( e ) => e.stopPropagation() );
	document.body.appendChild( panel );

	const render = () => {

		panel.innerHTML = '';
		const h = ( tag, cls, text ) => { const e = document.createElement( tag ); if ( cls ) e.className = cls; if ( text != null ) e.textContent = text; return e; };
		const head = h( 'div', 'head' );
		head.append( h( 'b', null, 'character' ) );
		const done = h( 'button', 'done', 'done' );
		done.addEventListener( 'click', () => api.toggle( false ) );
		head.append( done );
		panel.append( head );

		if ( onBase ) {

			const row = h( 'div', 'parts' );
			for ( const b of Object.keys( BASES ) ) {

				const btn = h( 'button', look.base === b ? 'on' : '', b );
				btn.addEventListener( 'click', async () => {

					if ( look.base === b || loading ) return;
					loading = true; look.base = b; save(); render();
					try { await onBase( b ); } finally { loading = false; render(); }

				} );
				row.append( btn );

			}

			panel.append( row );

		}

		panel.append( h( 'h3', null, 'body' ) );
		for ( const [ key, label ] of SLIDERS ) {

			if ( key === 'bust' && ! appearance.offers.bust ) continue;
			const row = h( 'label', 'slider' );
			row.append( h( 'span', null, label ) );
			const input = document.createElement( 'input' );
			Object.assign( input, { type: 'range', min: - 1, max: 1, step: 0.05, value: look[ key ] } );
			input.addEventListener( 'input', () => { look[ key ] = + input.value; update(); } );
			row.append( input );
			panel.append( row );

		}

		panel.append( h( 'h3', null, 'colours' ) );
		for ( const g of appearance.offers.colours ) {

			const row = h( 'div', 'colours' );
			row.append( h( 'span', null, g ) );
			const sw = h( 'div', 'swatches' );
			const pick = ( c ) => { look.colours[ g ] = c; update(); render(); };
			const orig = h( 'button', 'swatch orig' + ( look.colours[ g ] ? '' : ' on' ), '–' );
			orig.title = 'as made';
			orig.addEventListener( 'click', () => pick( null ) );
			sw.append( orig );
			for ( const c of SWATCHES[ g ] ?? [] ) {

				const b = h( 'button', 'swatch' + ( look.colours[ g ] === c ? ' on' : '' ) );
				b.style.background = c;
				b.addEventListener( 'click', () => pick( c ) );
				sw.append( b );

			}

			const custom = document.createElement( 'input' );
			Object.assign( custom, { type: 'color', value: look.colours[ g ] ?? '#888888', title: 'any colour' } );
			custom.addEventListener( 'input', () => { look.colours[ g ] = custom.value; update(); } );
			custom.addEventListener( 'change', () => render() );
			sw.append( custom );
			row.append( sw );
			panel.append( row );

		}

		if ( appearance.offers.parts.length ) {

			panel.append( h( 'h3', null, 'wearing' ) );
			const row = h( 'div', 'parts' );
			for ( const p of appearance.offers.parts ) {

				const b = h( 'button', look.hide[ p ] ? '' : 'on', PART_NAMES[ p ] ?? p );
				b.addEventListener( 'click', () => { look.hide[ p ] = ! look.hide[ p ]; update(); render(); } );
				row.append( b );

			}

			panel.append( row );

		}

		const reset = h( 'button', 'reset', 'reset all' );
		reset.addEventListener( 'click', () => { look = structuredClone( DEFAULT_LOOK ); update(); render(); } );
		panel.append( reset );

	};

	const api = {
		/** another character (a dropped VRM): its own appearance, the same look applied to it */
		setAppearance( a ) { appearance = a; look = appearance.apply( look ); if ( ! panel.hidden ) render(); },
		get open() { return ! panel.hidden; },
		toggle( v = panel.hidden ) { if ( v ) render(); panel.hidden = ! v; if ( ! v ) onClose(); }
	};
	return api;

}
