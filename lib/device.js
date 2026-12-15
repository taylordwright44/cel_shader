// Creates the GPUDevice for three.js.
//
// three r187's WebGPUBackend requests only the features in its own table and default limits. Creating the device here lets us request every optional
// feature we use and the adapter's full limits, then pass it as `new WebGPURenderer({ device })`.

/** Standard features we use when present. Order is irrelevant. */
export const OPTIONAL_FEATURES = [
	'core-features-and-limits',
	'timestamp-query',
	'subgroups',
	'shader-f16',
	'atomic-vec2u-min-max',
	'primitive-index',
	'float32-filterable',
	'float32-blendable',
	'rg11b10ufloat-renderable',
	'bgra8unorm-storage',
	'depth32float-stencil8',
	'depth-clip-control',
	'indirect-first-instance',
	'texture-formats-tier1',
	'texture-formats-tier2',
	'texture-compression-bc', // desktop GPUs
	'texture-compression-astc', // phones and tablets (without these two, KTX2Loader unpacks every texture to RGBA8)
	'texture-compression-etc2',
	'clip-distances',
	'dual-source-blending',
	'subgroup-size-control'
];

/** Non-standard Chromium features, only requested with `experimental: true`. */
export const EXPERIMENTAL_FEATURES = [
	'chromium-experimental-subgroup-matrix',
	'chromium-experimental-multi-draw-indirect',
	'chromium-experimental-timestamp-query-inside-passes'
];

/** Limits raised to the adapter maximum. Unknown keys (older browsers) are skipped. */
export const RAISED_LIMITS = [
	'maxBufferSize',
	'maxStorageBufferBindingSize',
	'maxStorageBuffersPerShaderStage',
	'maxStorageBuffersInVertexStage',
	'maxStorageBuffersInFragmentStage',
	'maxStorageTexturesPerShaderStage',
	'maxStorageTexturesInVertexStage',
	'maxStorageTexturesInFragmentStage',
	'maxSampledTexturesPerShaderStage',
	'maxUniformBufferBindingSize',
	'maxComputeWorkgroupStorageSize',
	'maxComputeInvocationsPerWorkgroup',
	'maxComputeWorkgroupSizeX',
	'maxComputeWorkgroupSizeY',
	'maxComputeWorkgroupSizeZ',
	'maxColorAttachmentBytesPerSample',
	'maxInterStageShaderVariables',
	'maxTextureDimension2D',
	'maxTextureArrayLayers',
	'maxBindingsPerBindGroup'
];

/**
 * @param {Object} [options]
 * @param {GPUPowerPreference} [options.powerPreference='high-performance']
 * @param {boolean} [options.experimental=false] - Also request chromium-experimental-* features.
 * @param {string[]} [options.disableFeatures=[]] - Features to withhold (to emulate lower tiers).
 * @param {import('./ledger.js').ResourceLedger} [options.ledger] - Instruments the device if given.
 */
export async function createDevice( { powerPreference = 'high-performance', experimental = false, disableFeatures = [], ledger = null } = {} ) {

	if ( typeof navigator === 'undefined' || navigator.gpu === undefined ) {

		throw new Error( 'WebGPU is unavailable (navigator.gpu is undefined). On Linux/X11 + NVIDIA, launch Chrome with the flags in README.md.' );

	}

	const adapter = await navigator.gpu.requestAdapter( { powerPreference } );

	if ( adapter === null ) throw new Error( 'navigator.gpu.requestAdapter() returned null.' );

	const wanted = experimental ? [ ...OPTIONAL_FEATURES, ...EXPERIMENTAL_FEATURES ] : OPTIONAL_FEATURES;
	const requiredFeatures = wanted.filter( ( f ) => adapter.features.has( f ) && ! disableFeatures.includes( f ) );

	const requiredLimits = {};

	for ( const key of RAISED_LIMITS ) {

		if ( key in adapter.limits ) requiredLimits[ key ] = adapter.limits[ key ];

	}

	const device = await adapter.requestDevice( { label: 'cel-forest', requiredFeatures, requiredLimits } );

	if ( ledger !== null ) ledger.instrument( device );

	device.lost.then( ( info ) => {

		if ( info.reason !== 'destroyed' ) console.error( `GPUDevice lost (${ info.reason }): ${ info.message }` );

	} );

	return { adapter, device, requiredFeatures, requiredLimits };

}

/** Plain-object snapshot of adapter + device capabilities, for result files. */
export function describeDevice( adapter, device ) {

	const limits = {};

	for ( const key in device.limits ) limits[ key ] = device.limits[ key ];

	const info = adapter.info ?? {};

	return {
		adapter: {
			vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
			subgroupMinSize: info.subgroupMinSize, subgroupMaxSize: info.subgroupMaxSize, isFallbackAdapter: info.isFallbackAdapter
		},
		adapterFeatures: [ ...adapter.features ].sort(),
		deviceFeatures: [ ...device.features ].sort(),
		deviceLimits: limits,
		wgslLanguageFeatures: navigator.gpu.wgslLanguageFeatures ? [ ...navigator.gpu.wgslLanguageFeatures ].sort() : [],
		userAgent: navigator.userAgent
	};

}
