# Studio から渡された建物を開き、保存（Ctrl+S・Cmd+S）のたびに、同じ GLB へ書き戻す。
#   blender --python open_in_blender.py -- building.glb [around.glb]
#   building.glb の形だけを書き戻す。around.glb は見比べるための周りの建物で、初めは隠してあり、選べず、書き戻しにも入らない
import os
import sys

import bpy
from bpy.app.handlers import persistent

AROUND = "まわり（書き戻さない）"
argv = sys.argv[sys.argv.index("--") + 1:]
GLB = os.path.abspath(argv[0])
KEY = "studio_glb"  # .blend を後で開き直しても書き戻せるように、場所を覚えておく


def load(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


@persistent
def write_back(*_):
    scene, layer = bpy.context.scene, bpy.context.view_layer
    target = scene.get(KEY)
    if not target:
        return
    around = bpy.data.collections.get(AROUND)
    skip = set(around.all_objects) if around else set()
    active = layer.objects.active
    mode = active.mode if active else "OBJECT"
    if mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")  # 編集中の形を確定させる
    chosen = [o for o in layer.objects if o.select_get()]
    hidden = [o for o in layer.objects if o not in skip and o.hide_get()]
    tmp = target[:-4] + ".tmp.glb"
    try:
        for o in hidden:
            o.hide_set(False)
        for o in layer.objects:
            o.select_set(o not in skip)
        bpy.ops.export_scene.gltf(filepath=tmp, export_format="GLB", use_selection=True, export_extras=True, export_apply=True, export_animations=False)
        os.replace(tmp, target)  # 書きかけを Studio に読ませない
        print("Studio に書き戻しました:", target)
    finally:
        for o in layer.objects:
            o.select_set(o in chosen)
        for o in hidden:
            o.hide_set(True)
        layer.objects.active = active
        if mode != "OBJECT" and active:
            bpy.ops.object.mode_set(mode=mode)


def setup():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    mine = load(GLB)
    if len(argv) > 1:
        col = bpy.data.collections.new(AROUND)
        bpy.context.scene.collection.children.link(col)
        grey = bpy.data.materials.new("まわり")
        grey.diffuse_color = (0.45, 0.47, 0.5, 1)
        for o in load(argv[1]):
            for c in list(o.users_collection):
                c.objects.unlink(o)
            col.objects.link(o)
            o.hide_select = True
            if o.type == "MESH":
                o.data.materials.clear()
                o.data.materials.append(grey)
        bpy.context.view_layer.layer_collection.children[col.name].hide_viewport = True  # 初めは直す建物だけを見せる。右上の一覧の目の印で出せる
    for o in bpy.context.view_layer.objects:
        o.select_set(o in mine)
    meshes = [o for o in mine if o.type == "MESH"]
    if meshes:
        bpy.context.view_layer.objects.active = max(meshes, key=lambda o: o.dimensions.x * o.dimensions.y * o.dimensions.z)  # 本体
    bpy.context.scene[KEY] = GLB
    bpy.app.handlers.save_post.append(write_back)
    bpy.ops.wm.save_as_mainfile(filepath=GLB[:-4] + ".blend")  # 名前を付けておく＝次からは Ctrl+S だけで済む


def look():
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            region = next((r for r in area.regions if r.type == "WINDOW"), None)
            if region:
                with bpy.context.temp_override(window=win, area=area, region=region):
                    bpy.ops.view3d.view_selected()
    return None


setup()
if not bpy.app.background:
    bpy.app.timers.register(look, first_interval=0.5)
