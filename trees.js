// Trees for the cel-shaded forest, as plain solid geometry for the meshlet pipeline: no cards, no alpha, no
// hand-made levels of detail — dense meshes, and the pipeline's clusters simplify them with distance (and cull them).
//
// broadleaf: a curved trunk with a root flare, limbs out to the crown's lobes (twigs into them), and a crown of
// puffy lobes, each a fine sphere pushed out into rounded leaf clumps (the scalloped "cauliflower" silhouette of
// painted trees). Normals blend the surface's own with the lobe's and the crown's outward directions: the toon bands
// sweep across whole clumps, the bumps only nudge them.
// conifer: a tapering trunk through 6 stacked skirts, each drooping toward a jagged hem of pointed tips, with a
// short underside back to the trunk; a spire on top.
//
// Both return { wood, crown } in tree space (ground at y 0): wood takes the bark (uv: u around, v up, at the
// trunk's scale), crown the foliage.
import * as THREE from 'three/webgpu';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const BARK_V = 6.2; // metres of bark a texture repeat (v)

// a tube along a curve through pts, radius radius( t ) (t 0 … 1 along it), its end closed to a point
export function tube( out, pts, radius, sides = 8, step = 0.5 ) {

	const curve = new THREE.CatmullRomCurve3( pts );
	const len = curve.getLength(), n = Math.max( 2, Math.ceil( len / step ) );
	const fr = curve.computeFrenetFrames( n, false );
	const pos = [], nrm = [], uvs = [], idx = [];
	const P = new THREE.Vector3(), d = new THREE.Vector3();
	for ( let i = 0; i <= n; i ++ ) {

		const t = i / n, r = radius( t );
		curve.getPointAt( t, P );
		for ( let j = 0; j <= sides; j ++ ) {

			const a = j / sides * Math.PI * 2;
			d.copy( fr.normals[ i ] ).multiplyScalar( Math.cos( a ) ).addScaledVector( fr.binormals[ i ], Math.sin( a ) );
			pos.push( P.x + d.x * r, P.y + d.y * r, P.z + d.z * r );
			nrm.push( d.x, d.y, d.z );
			uvs.push( j / sides, t * len / BARK_V );

		}

	}

	for ( let i = 0; i < n; i ++ ) for ( let j = 0; j < sides; j ++ ) {

		const a = i * ( sides + 1 ) + j, b = a + sides + 1;
		idx.push( a, b, a + 1, a + 1, b, b + 1 );

	}

	// the end: a point
	const o = pos.length / 3, T = curve.getTangentAt( 1 ), E = curve.getPointAt( 1 ).addScaledVector( T, radius( 1 ) );
	pos.push( E.x, E.y, E.z ); nrm.push( T.x, T.y, T.z ); uvs.push( 0.5, len / BARK_V );
	for ( let j = 0; j < sides; j ++ ) idx.push( n * ( sides + 1 ) + j, o, n * ( sides + 1 ) + j + 1 );

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nrm, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uvs, 2 ) );
	g.setIndex( idx );
	out.push( g );

}

const randomDir = ( rand, v = new THREE.Vector3() ) => {

	do v.set( rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1 ); while ( v.lengthSq() > 1 || v.lengthSq() < 0.01 );
	return v.normalize();

};

// a lobe: a fine sphere, its surface pushed out into ~clumps rounded leaf clumps (the union of domes), flattened
// a little underneath. Soft normals: its own, the lobe's and the crown's directions
function lobe( rand, c, r, crownC, detail ) {

	let g = new THREE.IcosahedronGeometry( 1, detail );
	g.deleteAttribute( 'normal' ); g.deleteAttribute( 'uv' );
	g = mergeVertices( g );
	const clumps = [];
	const count = Math.round( 9 + r * 6 );
	for ( let k = 0; k < count; k ++ ) {

		const d = randomDir( rand );
		if ( d.y < - 0.5 && rand() < 0.5 ) { k --; continue; }
		const ang = 0.42 + rand() * 0.3;
		clumps.push( { d, cos: Math.cos( ang ), h: 0.75 + rand() * 0.25 } );

	}

	const p = g.attributes.position, dir = new THREE.Vector3();
	for ( let i = 0; i < p.count; i ++ ) {

		dir.fromBufferAttribute( p, i ).normalize();
		let bump = 0;
		for ( const cl of clumps ) {

			const s = ( dir.dot( cl.d ) - cl.cos ) / ( 1 - cl.cos );
			if ( s > 0 ) bump = Math.max( bump, Math.sqrt( s ) * cl.h );

		}

		const rr = r * ( 0.8 + 0.24 * bump );
		p.setXYZ( i, c.x + dir.x * rr, c.y + dir.y * rr * ( dir.y < 0 ? 0.78 : 1 ), c.z + dir.z * rr );

	}

	g.computeVertexNormals();
	const n = g.attributes.normal, P = new THREE.Vector3(), N = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
	for ( let i = 0; i < p.count; i ++ ) {

		P.fromBufferAttribute( p, i );
		N.fromBufferAttribute( n, i );
		a.copy( P ).sub( c ).normalize();
		b.copy( P ).sub( crownC ).normalize();
		N.multiplyScalar( 0.45 ).addScaledVector( a, 0.55 ).addScaledVector( b, 0.35 ).normalize();
		n.setXYZ( i, N.x, N.y, N.z );

	}

	return g;

}

export function broadleafTree( rand ) {

	const wood = [], crown = [];
	const H = 4.4 + rand() * 1.0; // the fork
	const lean = new THREE.Vector3( ( rand() - 0.5 ) * 0.9, 0, ( rand() - 0.5 ) * 0.9 );
	const top = new THREE.Vector3( lean.x, H, lean.z );
	tube( wood, [ new THREE.Vector3( 0, - 0.3, 0 ), new THREE.Vector3( lean.x * 0.15, H * 0.35, lean.z * 0.15 ), new THREE.Vector3( lean.x * 0.6, H * 0.72, lean.z * 0.6 ), top, top.clone().add( new THREE.Vector3( 0, 1.6, 0 ) ) ],
		( t ) => ( 0.46 - 0.3 * t ) * ( 1 + 0.7 * Math.pow( Math.max( 0, 1 - t / 0.1 ), 2 ) ), 10, 0.45 );

	const crownC = top.clone().add( new THREE.Vector3( 0, 2.1, 0 ) );
	const lobes = [ { c: crownC.clone(), r: 2.5 + rand() * 0.3 }, { c: crownC.clone().add( new THREE.Vector3( ( rand() - 0.5 ) * 0.8, 1.7, ( rand() - 0.5 ) * 0.8 ) ), r: 1.7 + rand() * 0.3 } ];
	const side = 4 + Math.floor( rand() * 2 ), phase = rand() * Math.PI * 2;
	for ( let k = 0; k < side; k ++ ) {

		const a = phase + ( k + ( rand() - 0.5 ) * 0.5 ) / side * Math.PI * 2, d = 1.8 + rand() * 0.6;
		lobes.push( { c: new THREE.Vector3( top.x + Math.cos( a ) * d, H + 1.0 + rand() * 1.6, top.z + Math.sin( a ) * d ), r: 1.4 + rand() * 0.55 } );

	}

	const tmp = new THREE.Vector3();
	for ( const [ k, l ] of lobes.entries() ) {

		crown.push( lobe( rand, l.c, l.r, crownC, k === 0 ? 9 : 7 ) );
		if ( k < 2 ) continue;
		// a limb: from high on the trunk, out and up into the lobe; twigs from it toward the lobe's edge
		const from = new THREE.Vector3( lean.x * ( 0.75 + rand() * 0.25 ), H * ( 0.82 + rand() * 0.2 ), lean.z * ( 0.75 + rand() * 0.25 ) );
		const end = l.c.clone().lerp( crownC, 0.12 );
		const mid = from.clone().lerp( end, 0.5 ).add( tmp.set( 0, 0.35, 0 ) );
		tube( wood, [ from, mid, end ], ( t ) => 0.2 - 0.12 * t, 7, 0.4 );
		for ( let j = 0; j < 2; j ++ ) {

			const s = mid.clone().lerp( end, rand() * 0.6 );
			const e = randomDir( rand, tmp ).setY( Math.abs( tmp.y ) * 0.6 + 0.2 ).normalize().multiplyScalar( l.r * 0.72 ).add( l.c );
			tube( wood, [ s, s.clone().lerp( e, 0.5 ).add( new THREE.Vector3( 0, 0.15, 0 ) ), e ], ( t ) => 0.08 - 0.05 * t, 5, 0.4 );

		}

	}

	return { wood: mergeGeometries( wood ), crown: mergeGeometries( crown ) };

}

export function coniferTree( rand ) {

	const wood = [], crown = [];
	const tiers = 6, base = 1.7, rise = 1.5;
	const peak = base + ( tiers - 1 ) * rise + 2.6;
	tube( wood, [ new THREE.Vector3( 0, - 0.3, 0 ), new THREE.Vector3( 0, peak * 0.5, 0 ), new THREE.Vector3( 0, peak - 0.6, 0 ) ],
		( t ) => ( 0.42 - 0.36 * t ) * ( 1 + 0.6 * Math.pow( Math.max( 0, 1 - t / 0.08 ), 2 ) ), 8, 0.5 );

	const S = 64; // around
	for ( let i = 0; i < tiers; i ++ ) {

		const f = i / ( tiers - 1 );
		const R = 3.0 * ( 1 - f * 0.8 ) + 0.4, h = 2.7 - f * 0.7, yb = base + i * rise, yt = yb + h;
		const tips = Math.round( 8 + R * 3 ), twist = rand() * Math.PI * 2;
		const tipAt = ( a ) => {

			const u = ( a * tips / ( Math.PI * 2 ) + twist ) % 1;
			return Math.pow( 1 - Math.abs( u * 2 - 1 ), 1.6 ); // 1 at a tip, 0 between

		};
		// rings: down the top surface (s 0 → 1), then the underside back in (6 + 3)
		const rings = [];
		const TOP = 7;
		for ( let k = 0; k < TOP; k ++ ) rings.push( { s: k / ( TOP - 1 ), under: false } );
		for ( let k = 1; k <= 3; k ++ ) rings.push( { s: 1 - k / 3 * 0.85, under: true } );
		const pos = [], nrm = [], idx = [];
		for ( const ring of rings ) {

			for ( let j = 0; j < S; j ++ ) {

				const a = j / S * Math.PI * 2, tip = tipAt( a ), s = ring.s;
				let r, y;
				if ( ! ring.under ) {

					r = ( i === tiers - 1 ? 0.0 : 0.18 ) + R * Math.pow( s, 0.9 ) * ( 1 + 0.2 * tip * s * s );
					y = yt - h * s + 0.28 * Math.sin( Math.PI * s ) - 0.45 * tip * s * s * s;
					if ( i === tiers - 1 && s === 0 ) y += 0.5; // the spire

				} else {

					const hem = yt - h - 0.45 * tip;
					r = R * s * ( 1 + 0.2 * tip * s * s ) + 0.2;
					y = hem + ( 1 - s ) * 0.75 + 0.06;

				}

				pos.push( Math.cos( a ) * r, y, Math.sin( a ) * r );
				// soft: out and up on top, mostly down beneath
				const n = ring.under ? new THREE.Vector3( Math.cos( a ) * 0.35, - 1, Math.sin( a ) * 0.35 ) : new THREE.Vector3( Math.cos( a ), 0.75, Math.sin( a ) );
				n.normalize(); nrm.push( n.x, n.y, n.z );

			}

		}

		for ( let k = 0; k < rings.length - 1; k ++ ) for ( let j = 0; j < S; j ++ ) {

			const a = k * S + j, b = ( k + 1 ) * S + j, a1 = k * S + ( j + 1 ) % S, b1 = ( k + 1 ) * S + ( j + 1 ) % S;
			idx.push( a, b, a1, a1, b, b1 );

		}

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
		g.setIndex( idx );
		g.computeVertexNormals();
		// blend the surface's normal with the soft one (the tips still catch the bands)
		const gn = g.attributes.normal, N = new THREE.Vector3(), M = new THREE.Vector3();
		for ( let v = 0; v < gn.count; v ++ ) {

			N.fromBufferAttribute( gn, v ); M.fromArray( nrm, v * 3 );
			N.multiplyScalar( 0.4 ).addScaledVector( M, 0.6 ).normalize();
			gn.setXYZ( v, N.x, N.y, N.z );

		}

		crown.push( g );

	}

	return { wood: mergeGeometries( wood ), crown: mergeGeometries( crown ) };

}
