// The settings menu: a scrollable panel under the readout (top left), opened by a tap or click on the readout or
// by I. On top, the full readout (stats); below, rows of settings, each a row of choice buttons:
//   { label, options: [ names ], get: () => index, set: ( index ) => {} }  applied at once
//   { label, options, values, param, def }                                   built at load: reloads the page
//                                                                             with URL param=values[ i ]
//   { label, action: () => {}, text }                                          a single button
// Reload rows show the value in the URL (or `def`).

export function createMenu( rows ) {

	const panel = document.createElement( 'div' );
	panel.id = 'menu';
	panel.hidden = true;
	const stats = document.createElement( 'pre' );
	stats.className = 'stats';
	panel.appendChild( stats );
	const q = new URLSearchParams( location.search );
	const refreshers = [];

	for ( const row of rows ) {

		if ( row.heading ) { const h = document.createElement( 'h3' ); h.textContent = row.heading; panel.appendChild( h ); continue; }
		const el = document.createElement( 'div' );
		el.className = 'row';
		const label = document.createElement( 'span' );
		label.className = 'label';
		label.textContent = row.label + ( row.param ? ' ↻' : '' );
		el.appendChild( label );
		const btns = document.createElement( 'span' );
		btns.className = 'choices';
		el.appendChild( btns );
		if ( row.action ) {

			const b = document.createElement( 'button' );
			b.textContent = row.text ?? row.label;
			b.addEventListener( 'click', ( e ) => { e.stopPropagation(); row.action(); } );
			btns.appendChild( b );

		} else {

			const cur = row.param ? () => Math.max( 0, row.values.indexOf( q.get( row.param ) ?? row.def ) ) : row.get;
			const bs = row.options.map( ( name, i ) => {

				const b = document.createElement( 'button' );
				b.textContent = name;
				b.addEventListener( 'click', ( e ) => {

					e.stopPropagation();
					if ( row.param ) {

						if ( i === cur() ) return;
						const u = new URL( location.href );
						u.searchParams.set( row.param, row.values[ i ] );
						location.replace( u );
						return;

					}

					row.set( i ); refresh();

				} );
				btns.appendChild( b );
				return b;

			} );
			refreshers.push( () => { const c = cur(); bs.forEach( ( b, i ) => b.classList.toggle( 'on', i === c ) ); } );

		}

		panel.appendChild( el );

	}

	const note = document.createElement( 'p' );
	note.className = 'note';
	note.textContent = '↻ reloads the page';
	panel.appendChild( note );
	// (taps and clicks inside stay inside: not the start overlay's, not pointer lock's)
	for ( const t of [ 'click', 'pointerdown' ] ) panel.addEventListener( t, ( e ) => e.stopPropagation() );
	document.body.appendChild( panel );

	const refresh = () => { for ( const r of refreshers ) r(); };
	return {
		get open() { return ! panel.hidden; },
		toggle( v = panel.hidden ) { panel.hidden = ! v; if ( v ) refresh(); },
		refresh,
		setStats( text ) { stats.textContent = text; }
	};

}
