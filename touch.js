// Touch controls (phones, tablets): shown on touch screens (or with URL touch=1).
// - left side: a joystick, resting at the bottom left; it jumps to where the thumb lands on the left half; tilt to
//   walk, push to the rim to run
// - right side: drag to look around
// - buttons: jump (in flight: up), fly, third / first person; punch, block (held), dodge roll, crouch (on / off);
//   the character creator (top right)
//   (the clock and the readout take taps: main.js)
// Pointer events with pointerType 'touch' (each finger its own pointer), so the two thumbs work at once.

export const isTouch = () => new URLSearchParams( location.search ).get( 'touch' ) === '1' ||
	( matchMedia( '(pointer: coarse)' ).matches && navigator.maxTouchPoints > 0 );

/**
 * @param {Object} o
 * @param {Object} o.player — its `stick` ({ x, y, run }) is written; `keys` gets 'Space' while jump is held
 * @param {Function} o.look — ( dx, dy ) in pixels
 * @param {Function} o.toggleView, o.toggleFly
 * @param {Object} o.moves — main.js: punch(), roll(), block( on ), crouch() → on
 * @param {Function} [o.openCreator]
 */
export function setupTouch( { player, look, toggleView, toggleFly, moves, openCreator } ) {

	document.body.classList.add( 'touch' );
	const ui = document.createElement( 'div' );
	ui.id = 'touch';
	ui.innerHTML = `
		<div class="zone left"></div><div class="zone right"></div>
		<div class="stick rest"><div class="knob"></div></div>
		<button class="btn jump" aria-label="jump">⤒</button>
		<button class="btn fly" aria-label="fly">✈</button>
		<button class="btn view" aria-label="third or first person">👁</button>
		<button class="btn punch" aria-label="punch">✊</button>
		<button class="btn block" aria-label="block">⛨</button>
		<button class="btn roll" aria-label="dodge roll">↻</button>
		<button class="btn crouch" aria-label="crouch">⤓</button>
		<button class="btn creator" aria-label="character creator">👤</button>`;
	document.body.appendChild( ui );
	const stick = ui.querySelector( '.stick' ), knob = ui.querySelector( '.knob' );
	const R = 56; // the stick's reach, px
	player.stick = { x: 0, y: 0, run: false };

	// the joystick: the first finger down on the left half
	let stickId = null, sx = 0, sy = 0;
	const left = ui.querySelector( '.zone.left' ), right = ui.querySelector( '.zone.right' );
	left.addEventListener( 'pointerdown', ( e ) => {

		if ( stickId !== null ) return;
		stickId = e.pointerId; sx = e.clientX; sy = e.clientY;
		try { left.setPointerCapture( e.pointerId ); } catch {} // (keeps the drag when the thumb strays over the line)
		stick.style.left = sx + 'px'; stick.style.top = sy + 'px';
		stick.classList.add( 'on' ); stick.classList.remove( 'rest' ); knob.style.transform = '';

	} );
	left.addEventListener( 'pointermove', ( e ) => {

		if ( e.pointerId !== stickId ) return;
		let dx = e.clientX - sx, dy = e.clientY - sy;
		const d = Math.hypot( dx, dy );
		if ( d > R ) { dx *= R / d; dy *= R / d; }
		knob.style.transform = `translate(${ dx }px, ${ dy }px)`;
		const m = Math.min( 1, d / R );
		player.stick.x = dx / R; player.stick.y = dy / R;
		player.stick.run = m > 0.92;
		knob.classList.toggle( 'run', player.stick.run );

	} );
	const endStick = ( e ) => {

		if ( e.pointerId !== stickId ) return;
		stickId = null; player.stick.x = player.stick.y = 0; player.stick.run = false;
		stick.classList.remove( 'on' ); knob.classList.remove( 'run' ); knob.style.transform = '';
		stick.style.left = stick.style.top = ''; stick.classList.add( 'rest' );

	};
	left.addEventListener( 'pointerup', endStick );
	left.addEventListener( 'pointercancel', endStick );

	// looking: fingers on the right half
	const lookers = new Map();
	right.addEventListener( 'pointerdown', ( e ) => { lookers.set( e.pointerId, [ e.clientX, e.clientY ] ); try { right.setPointerCapture( e.pointerId ); } catch {} } );
	right.addEventListener( 'pointermove', ( e ) => {

		const p = lookers.get( e.pointerId );
		if ( ! p ) return;
		look( e.clientX - p[ 0 ], e.clientY - p[ 1 ] );
		p[ 0 ] = e.clientX; p[ 1 ] = e.clientY;

	} );
	const endLook = ( e ) => lookers.delete( e.pointerId );
	right.addEventListener( 'pointerup', endLook );
	right.addEventListener( 'pointercancel', endLook );

	// buttons
	const hold = ( el, down, up ) => {

		el.addEventListener( 'pointerdown', ( e ) => { e.preventDefault(); el.classList.add( 'down' ); down(); } );
		const end = () => { el.classList.remove( 'down' ); up?.(); };
		el.addEventListener( 'pointerup', end ); el.addEventListener( 'pointercancel', end ); el.addEventListener( 'pointerleave', end );

	};
	hold( ui.querySelector( '.jump' ), () => player.keys.add( 'Space' ), () => player.keys.delete( 'Space' ) );
	hold( ui.querySelector( '.fly' ), () => { toggleFly(); ui.querySelector( '.fly' ).classList.toggle( 'active', player.fly ); } );
	hold( ui.querySelector( '.view' ), toggleView );
	hold( ui.querySelector( '.punch' ), moves.punch );
	hold( ui.querySelector( '.block' ), () => moves.block( true ), () => moves.block( false ) );
	hold( ui.querySelector( '.roll' ), moves.roll );
	if ( openCreator ) hold( ui.querySelector( '.creator' ), openCreator ); else ui.querySelector( '.creator' ).remove();
	hold( ui.querySelector( '.crouch' ), () => ui.querySelector( '.crouch' ).classList.toggle( 'active', moves.crouch() ) );

	// no page scrolling, zooming or long-press menus while playing
	for ( const t of [ 'touchstart', 'touchmove' ] ) document.addEventListener( t, ( e ) => { if ( e.target.closest?.( '#touch, canvas' ) ) e.preventDefault(); }, { passive: false } );
	document.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );

}
