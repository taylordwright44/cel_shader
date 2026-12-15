// The menu's benchmark: on the device itself (a phone), from where the player stands. Measures the frame with
// everything on, then with each part switched off in turn, and shows what each costs: GPU time (timestamp queries,
// where the device has them), CPU time and the frame time. The view must stay still meanwhile (it says so).

/**
 * @param {Object} o
 * @param {Array} o.steps — [ name, off: () => undo ]: switches a part off and returns how to switch it back (no
 *   "everything on" step: the benchmark measures that between every two)
 * @param {Function} o.sample — () => { gpu, render, compute, cpu }: the last frame's times, ms (gpu null: no timer)
 * @param {Function} [o.onProgress] — ( text )
 * @return {Promise<string>} the report
 */
export async function runBenchmark( { steps, sample, onProgress = () => {} } ) {

	const frames = ( n ) => new Promise( ( r ) => { let k = 0; const f = () => ( ++ k >= n ? r() : requestAnimationFrame( f ) ); requestAnimationFrame( f ); } );
	const measure = async () => {

		await frames( 30 ); // (settle: shaders, the timer's latency)
		let gpu = 0, render = 0, compute = 0, cpu = 0, timed = true;
		const N = 60, t0 = performance.now();
		for ( let i = 0; i < N; i ++ ) {

			await frames( 1 );
			const s = sample();
			if ( s.gpu === null ) timed = false;
			gpu += s.gpu ?? 0; render += s.render ?? 0; compute += s.compute ?? 0; cpu += s.cpu;

		}

		const frame = ( performance.now() - t0 ) / N;
		return { gpu: timed ? gpu / N : null, render: render / N, compute: compute / N, cpu: cpu / N, frame };

	};

	const f1 = ( x ) => ( x === null ? '–' : x.toFixed( 1 ) );
	const sub = ( a, b ) => ( a === null || b === null ? null : a - b );
	const mean = ( a, b ) => ( a === null || b === null ? null : ( a + b ) / 2 );
	// everything on between every two steps: each part's saving against the mean of the "on" just before and just
	// after it (the device's clocks and heat drift over a minute; a phone's timer is coarse)
	const ons = [], offs = [];
	onProgress( `benchmark 1 / ${ 2 * steps.length + 1 }: everything on… hold still` );
	ons.push( await measure() );
	for ( let i = 0; i < steps.length; i ++ ) {

		const [ name, off ] = steps[ i ];
		onProgress( `benchmark ${ 2 * i + 2 } / ${ 2 * steps.length + 1 }: ${ name } off… hold still` );
		const undo = off();
		offs.push( await measure() );
		undo();
		onProgress( `benchmark ${ 2 * i + 3 } / ${ 2 * steps.length + 1 }: everything on… hold still` );
		ons.push( await measure() );

	}

	const all = ( k ) => ons.reduce( ( a, r ) => ( a === null || r[ k ] === null ? null : a + r[ k ] ), 0 );
	const avgOn = ( k ) => { const t = all( k ); return t === null ? null : t / ons.length; };
	const gpus = ons.map( ( r ) => r.gpu ).filter( ( x ) => x !== null );
	const lines = [
		`everything on: GPU ${ f1( avgOn( 'gpu' ) ) } ms (render ${ f1( avgOn( 'render' ) ) }, compute ${ f1( avgOn( 'compute' ) ) }), CPU ${ f1( avgOn( 'cpu' ) ) } ms, frame ${ f1( avgOn( 'frame' ) ) } ms (${ ( 1000 / avgOn( 'frame' ) ).toFixed( 0 ) } fps)`,
		gpus.length ? `  (GPU with everything on ranged ${ f1( Math.min( ...gpus ) ) }–${ f1( Math.max( ...gpus ) ) } ms over the run)` : '  (no GPU timer on this device: the frame time only)',
		'each part off — what it saves, ms (GPU, CPU, frame):'
	];
	steps.forEach( ( [ name ], i ) => {

		const on = { gpu: mean( ons[ i ].gpu, ons[ i + 1 ].gpu ), cpu: mean( ons[ i ].cpu, ons[ i + 1 ].cpu ), frame: mean( ons[ i ].frame, ons[ i + 1 ].frame ) };
		lines.push( `  ${ name }: ${ f1( sub( on.gpu, offs[ i ].gpu ) ) }, ${ f1( sub( on.cpu, offs[ i ].cpu ) ) }, ${ f1( sub( on.frame, offs[ i ].frame ) ) }` );

	} );

	return lines.join( '\n' );

}
