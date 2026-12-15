# FBX → GLB (Draco), one per model: meshes only, material names kept (no images), no vertex colours
import bpy, sys, os
args = sys.argv[sys.argv.index('--') + 1:]
out = args[0]
for pair in args[1:]:
    src, name = pair.split('=>')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=src)
    for o in list(bpy.data.objects):
        if o.type != 'MESH': bpy.data.objects.remove(o)
        else:
            for a in list(o.data.color_attributes): o.data.color_attributes.remove(a)
    bpy.ops.export_scene.gltf(filepath=os.path.join(out, name + '.glb'), export_format='GLB',
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
        export_draco_position_quantization=14, export_draco_normal_quantization=10, export_draco_texcoord_quantization=12,
        export_image_format='NONE', export_materials='EXPORT', export_yup=True, export_apply=True,
        export_tangents=False, export_animations=False, export_cameras=False, export_lights=False)
    print('OK', name, os.path.getsize(os.path.join(out, name + '.glb')))
