// The world's terrain as pure functions (no three.js): used by the generation workers (gen-worker.js) and the
// page. Deterministic from a seed.
//
//   inner world  WORLD m square (walkable), a CELL m grid, cut into tiles of TILE cells
//   outer ring   OUTER m square around it, an OCELL m grid (the far view: mountains past the world's edge)
//
// Landscape, from large to small: a domain-warped continent field (lowlands, lakes where it dips under the sea level),
// ridged mountain ranges in a mask that keeps them 0.4–1 km away from the spawn, rolling hills, fine detail; dry
// regions are terraced into mesas (striped red rock and sand). Biomes come from moisture, dryness, height and slope.

import { createNoise3, fbm, ridged } from './lib/noise.js';

export const WORLD = 8192, HALF = WORLD / 2;
export const OUTER = 24576, OHALF = OUTER / 2, OCELL = 32, ON = OUTER / OCELL;
export const TILE = 64; // cells per tile (inner and outer)
export const SEA = 0;
export const SNOW = 330; // m: the snow line (± its noise)

const sm = ( a, b, x ) => { const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) ); return t * t * ( 3 - 2 * t ); };
const mix = ( a, b, t ) => a + ( b - a ) * t;
const hex = ( h ) => [ ( ( h >> 16 ) & 255 ) / 255, ( ( h >> 8 ) & 255 ) / 255, ( h & 255 ) / 255 ];
const mixc = ( a, b, t ) => [ mix( a[ 0 ], b[ 0 ], t ), mix( a[ 1 ], b[ 1 ], t ), mix( a[ 2 ], b[ 2 ], t ) ];

const C = {
	meadow: hex( 0x8cc04a ), grass: hex( 0x62a23a ), forest: hex( 0x3b6b2c ), alpine: hex( 0x8b9a62 ), rock: hex( 0x8b887e ),
	sand: hex( 0xdcc78e ), flat: hex( 0xe0bf85 ), strata: [ hex( 0xd9a066 ), hex( 0xc0693d ), hex( 0xe6c58f ), hex( 0xb0522e ), hex( 0xcf8a52 ) ]
};

export function createTerrain( seed = 7 ) {

	const n = createNoise3( seed ), m = createNoise3( seed * 7 + 3 );

	const fields = ( x, z ) => {

		const wx = x + 240 * fbm( m, x / 1100, 1.7, z / 1100, { octaves: 3 } );
		const wz = z + 240 * fbm( m, x / 1100, 8.3, z / 1100, { octaves: 3 } );
		const r = Math.hypot( x, z );
		const home = sm( 220, 700, r ); // 0 in the spawn meadow
		const cont = fbm( n, wx / 2600, 0.5, wz / 2600, { octaves: 3 } );
		const mtn = sm( - 0.08, 0.22, fbm( n, wx / 1800 + 7, 4.4, wz / 1800, { octaves: 2 } ) ) * sm( 400, 1000, r );
		const dry = sm( 0.05, 0.22, fbm( m, x / 2200, 2.2, z / 2200 + 5, { octaves: 2 } ) ) * sm( 600, 1300, r );
		const moist = fbm( m, x / 650, 5.5, z / 650, { octaves: 3 } );
		return { wx, wz, r, home, cont, mtn, dry, moist };

	};

	const height = ( x, z, f = fields( x, z ) ) => {

		const { wx, wz, home, cont, mtn, dry } = f;
		let h = 28 + cont * 200 * home; // lowlands; lakes where the continent dips (never at the spawn)
		h += fbm( n, wx / 420, 3.1, wz / 420, { octaves: 4 } ) * mix( 10, 42, home );
		h += fbm( n, x / 80, 9.9, z / 80, { octaves: 3 } ) * 3.5;
		h += mtn * Math.pow( ridged( n, wx / 1100, 6.6, wz / 1100, { octaves: 6 } ), 1.7 ) * 720;
		if ( dry > 0 ) { // mesas: terraces 24 m high with steep risers

			const step = 24, k = h / step, fl = Math.floor( k );
			h = mix( h, ( fl + sm( 0.5, 0.92, k - fl ) ) * step, dry * 0.85 );

		}

		return h;

	};

	/** ground colour (linear 0..1, sRGB-encoded values) and biome weights at a point, given its height and slope (rise / run) */
	const biome = ( x, z, h, slope, f ) => {

		const lush = sm( - 0.15, 0.35, f.moist ) * ( 1 - f.dry );
		const shore = 1 - sm( SEA + 1, SEA + 3.5, h );
		const steep = sm( 0.55, 0.95, slope );
		const high = sm( 170, 300, h );
		let tree = sm( - 0.05, 0.3, f.moist ) * ( 1 - f.dry ) * ( 1 - sm( 0.45, 0.7, slope ) ) * ( 1 - sm( SNOW - 60, SNOW - 10, h ) ) * sm( SEA + 2.5, SEA + 5, h );
		tree *= sm( 60, 160, f.r ) * 0.95 + 0.05; // the spawn meadow: a few trees
		const grass = ( 1 - f.dry ) * ( 1 - shore ) * ( 1 - steep ) * ( 1 - sm( SNOW - 40, SNOW, h ) );
		const rocky = Math.max( steep, f.mtn * high * 0.6, f.dry * 0.5 );

		let c = mixc( C.meadow, C.grass, lush );
		c = mixc( c, C.forest, tree * 0.75 ); // forests read as dark masses from afar (where the trees themselves are culled)
		c = mixc( c, C.alpine, high * 0.7 );
		if ( f.dry > 0 ) {

			const band = C.strata[ ( ( Math.floor( h / 7 ) % 5 ) + 5 ) % 5 ];
			c = mixc( c, slope < 0.25 ? C.flat : band, f.dry );

		}

		c = mixc( c, C.sand, shore );
		c = mixc( c, C.rock, steep * ( 1 - f.dry * 0.6 ) );
		const v = 0.93 + 0.14 * n( x / 37, 2.2, z / 37 ); // painterly brightness patches
		c = [ c[ 0 ] * v, c[ 1 ] * v, c[ 2 ] * v ];
		// surface for the detail textures: sand (beaches, dry flats) and rock (cliffs, high mountain ground)
		const sand = Math.max( shore, f.dry * ( 1 - steep ) );
		const rock = Math.max( steep * ( 1 - f.dry * 0.4 ), f.mtn * high * 0.6 );
		return { c, tree, grass, rocky, dry: f.dry, sand, rock };

	};

	return { fields, height, biome, noise: n };

}

/** inner grid: vertex count per side for a cell size */
export const innerN = ( cell ) => Math.round( WORLD / cell );
