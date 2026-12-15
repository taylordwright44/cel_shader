// Deterministic seeded noise for procedural test scenes (CPU side). Benchmarks need scenes that
// are bit-identical between runs, so nothing here uses Math.random().

export function mulberry32( seed ) {

	let a = seed >>> 0;

	return () => {

		a = ( a + 0x6D2B79F5 ) >>> 0;
		let t = a;
		t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
		t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

// 3D gradient noise (Perlin-style) with a seeded permutation table.
export function createNoise3( seed = 1 ) {

	const rand = mulberry32( seed );
	const perm = new Uint8Array( 512 );
	const p = Array.from( { length: 256 }, ( _, i ) => i );

	for ( let i = 255; i > 0; i -- ) {

		const j = Math.floor( rand() * ( i + 1 ) );
		[ p[ i ], p[ j ] ] = [ p[ j ], p[ i ] ];

	}

	for ( let i = 0; i < 512; i ++ ) perm[ i ] = p[ i & 255 ];

	const fade = ( t ) => t * t * t * ( t * ( t * 6 - 15 ) + 10 );
	const lerp = ( a, b, t ) => a + t * ( b - a );

	const grad = ( h, x, y, z ) => {

		const u = ( h & 15 ) < 8 ? x : y;
		const v = ( h & 15 ) < 4 ? y : ( ( h & 15 ) === 12 || ( h & 15 ) === 14 ) ? x : z;
		return ( ( h & 1 ) ? - u : u ) + ( ( h & 2 ) ? - v : v );

	};

	return ( x, y, z ) => {

		const X = Math.floor( x ) & 255, Y = Math.floor( y ) & 255, Z = Math.floor( z ) & 255;
		x -= Math.floor( x ); y -= Math.floor( y ); z -= Math.floor( z );
		const u = fade( x ), v = fade( y ), w = fade( z );
		const A = perm[ X ] + Y, AA = perm[ A ] + Z, AB = perm[ A + 1 ] + Z;
		const B = perm[ X + 1 ] + Y, BA = perm[ B ] + Z, BB = perm[ B + 1 ] + Z;

		return lerp(
			lerp( lerp( grad( perm[ AA ], x, y, z ), grad( perm[ BA ], x - 1, y, z ), u ),
				lerp( grad( perm[ AB ], x, y - 1, z ), grad( perm[ BB ], x - 1, y - 1, z ), u ), v ),
			lerp( lerp( grad( perm[ AA + 1 ], x, y, z - 1 ), grad( perm[ BA + 1 ], x - 1, y, z - 1 ), u ),
				lerp( grad( perm[ AB + 1 ], x, y - 1, z - 1 ), grad( perm[ BB + 1 ], x - 1, y - 1, z - 1 ), u ), v ),
			w );

	};

}

export function fbm( noise, x, y, z, { octaves = 5, lacunarity = 2, gain = 0.5 } = {} ) {

	let sum = 0, amp = 1, freq = 1, norm = 0;

	for ( let i = 0; i < octaves; i ++ ) {

		sum += amp * noise( x * freq, y * freq, z * freq );
		norm += amp;
		amp *= gain;
		freq *= lacunarity;

	}

	return sum / norm;

}

// Ridged multifractal: sharp crests, good for rock / mountain silhouettes.
export function ridged( noise, x, y, z, { octaves = 5, lacunarity = 2, gain = 0.5 } = {} ) {

	let sum = 0, amp = 1, freq = 1, norm = 0;

	for ( let i = 0; i < octaves; i ++ ) {

		const n = 1 - Math.abs( noise( x * freq, y * freq, z * freq ) );
		sum += amp * n * n;
		norm += amp;
		amp *= gain;
		freq *= lacunarity;

	}

	return sum / norm;

}
