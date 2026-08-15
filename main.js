import * as THREE from "three/webgpu";
import { uv, texture, mix, uniform ,Fn,vec4, textureLoad, positionLocal,vec2,vec3,sin,rotate,pow,smoothstep,frontFacing} from "three/tsl";
import GUI from "lil-gui";
const t0 = "/t0.avif";
const t1 = "/t1.jpg";
const t2 = "/t2.avif";
import { easeInOutCubic, easeOutQuad } from 'tsl-easings';
import { smootherstep } from "three/src/math/MathUtils.js";

// progress(0..1) のタイムラインから [start,end] の区間だけを 0..1 に切り出す。
// 区間外は clamp されるので「その段階が始まる前 / 終わった後」は止まったままになる
const stage = (p, start, end) => p.sub(start).div(end - start).clamp(0, 1);
const Z_TRAVEL = 1.2; // 段階2でカメラ側へ寄る距離

export default class Sketch {
  constructor(options) {
    this.scene = new THREE.Scene();
    this.container = options.dom;
    this.width = this.container.offsetWidth;
    this.height = this.container.offsetHeight;

    this.renderer = new THREE.WebGPURenderer({
      antialias: true,
      alpha: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(this.width, this.height);
    this.renderer.setClearColor(0x777777, 1);
    this.container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(70, this.width / this.height, 0.01, 1000);
    this.camera.position.set(0, 0, 1);

    this.isPlaying = true;
    this.time = 0;

    this.loader = new THREE.TextureLoader();
    this.textures = [this.loader.load(t1), this.loader.load(t2)];
    this.textures.forEach((t) => (t.colorSpace = THREE.SRGBColorSpace));

    // NodeMaterial に material.uniforms は無いので TSL の uniform ノードで持つ
    this.uniforms = {
      time: uniform(0),
      progress: uniform(0),
      resolution: uniform(new THREE.Vector4()),
    };
    this.settings = { progress: 0 };
    this.anim = null; // ボタン押下中のトゥイーン状態
  }

  // WebGPU のデバイス取得は非同期なので constructor から分離する
  async init() {
    await this.renderer.init();
    this.addObjects();
    this.resize();
    this.setupResize();
    this.setupGUI();
    this.setupPointer();
    this.renderer.setAnimationLoop(this.render.bind(this));
  }

  setupGUI() {
    this.gui = new GUI();
    this.progressCtrl = this.gui
      .add(this.settings, "progress", 0, 1, 0.01)
      .onChange((value) => {
        this.anim = null; // スライダーを触ったらトゥイーンを止める
        this.uniforms.progress.value = value;
      });
  }

  // メッシュ自体をクリックしたときだけトグルする
  // 折りたたみは頂点シェーダ側の変形なので、レイキャストの当たり判定は
  // 変形前の平面（progress=0 の見た目）のまま。折った状態でも元の矩形をクリックで戻る
  setupPointer() {
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    const el = this.renderer.domElement;

    const updatePointer = (e) => {
      const rect = el.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const hitMesh = () => {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      return this.raycaster.intersectObject(this.mesh, false).length > 0;
    };

    el.addEventListener("pointermove", (e) => {
      updatePointer(e);
      el.style.cursor = hitMesh() ? "pointer" : "";
    });

    el.addEventListener("pointerdown", (e) => {
      updatePointer(e);
      if (!hitMesh()) return;
      const to = this.uniforms.progress.value < 0.5 ? 1 : 0;
      this.animateProgress(to, 2400); // 2段階ぶんの尺
    });
  }

  animateProgress(to, duration = 1600) {
    this.anim = {
      from: this.uniforms.progress.value,
      to,
      start: performance.now(),
      duration,
    };
  }

  updateProgressAnim() {
    if (!this.anim) return;
    const { from, to, start, duration } = this.anim;
    const t = Math.min((performance.now() - start) / duration, 1);
    const value = from + (to - from) * t;
    this.uniforms.progress.value = value;
    this.settings.progress = value;
    this.progressCtrl?.updateDisplay();
    if (t === 1) this.anim = null;
  }

  setupResize() {
    window.addEventListener("resize", this.resize.bind(this));
  }

  resize() {
    this.width = this.container.offsetWidth;
    this.height = this.container.offsetHeight;
    this.renderer.setSize(this.width, this.height);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.uniforms.resolution.value.set(
      this.width,
      this.height,
      1 / this.width,
      1 / this.height
    );
  }

  addObjects() {
    this.material = new THREE.MeshBasicNodeMaterial({
      color:0xff000000,
      side:THREE.DoubleSide,
      wireframe:false
    });
    const mymap = new THREE.TextureLoader().load(t1);
    // uniform() は呼ぶたびに別ノードになるので、必ず this.uniforms の実体を使う
    const { time, progress } = this.uniforms;
    mymap.colorSpace = THREE.SRGBColorSpace;
     this.material.colorNode=Fn(()=>{
      // 裏面は鏡像になるので、回転軸(X)に対応する v を反転して向きを揃える
      let backUv = vec2(uv().x, uv().y.oneMinus());
      let finalUv = frontFacing.select(uv(), backUv);
      return texture(mymap,finalUv)
    //  return positionLocal;
     })();
     this.material.positionNode=Fn(()=>{
      let pos = positionLocal.toVar();
      let center = vec3(0,0,.5);

      // --- 段階1: 折りたたみ（X軸まわりの回転） progress 0.0 → 0.55 ---
      let pFold = stage(progress, 0.0, 0.55);
      let offset = uv().y.add(uv().x).mul(0.4).clamp(0,1);
      // offset で頂点ごとに遅延させた 0..1 のランプ。このままだと両端が折れ線になるので
      // ランプ自体にもイージングをかけて、各頂点の折れ始め/折れ終わりを滑らかにする
      let ramp = easeOutQuad(pFold).sub(pow(offset.mul(0.4),2)).div(0.6).clamp(0,1);
      let smoothProgress = easeInOutCubic(ramp);
      pos = rotate(pos.sub(center),vec3(smoothProgress.mul(-3.1415),0.0,0.0));

      // --- 段階2: z 方向にカメラへ寄る progress 0.45 → 1.0 ---
      // 段階1と 0.1 だけ重ねて、回転の終わりと移動の始まりを繋ぐ（完全に分けると間が空いて見える）
      let pMove = easeInOutCubic(stage(progress, 0.45, 1.0));
      pos = pos.add(vec3(0, 0, pMove.mul(Z_TRAVEL)));

      return pos;
     })();
    // this.material.positionNode=Fn(()=>{
    //   let pos=positionLocal.toVar();
    //   let radius = -0.7;
    //   let center=vec3(0. , 0. , radius);
    //   let fastScale=smoothstep(0,0.3,progress);
    //   let fastScaleBack=smoothstep(0.7,1,progress).oneMinus();
    //   let posSpherical = positionLocal.toVar();
    //   posSpherical = posSpherical.sub(center);
    //   posSpherical.yz = posSpherical.yz.normalize();
    //   posSpherical = posSpherical.mul(vec3(.5,.4,1));
    //   posSpherical = rotate(posSpherical,vec3(progress.mul(2*3.1415),0,0));
    //   let final = mix(pos ,posSpherical ,fastScale.mul(fastScaleBack));
    //   return final
    //  })();
    // this.material.colorNode = mix(
    //   texture(this.textures[0], uv()),
    //   texture(this.textures[1], uv()),
    //   this.uniforms.progress
    // );

    this.geometry = new THREE.PlaneGeometry(1.6, 1, 100, 100);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.scene.add(this.mesh);
  }

  render() {
    if (!this.isPlaying) return;
    this.time += 0.05;
    this.uniforms.time.value = this.time;
    this.updateProgressAnim();
    this.renderer.render(this.scene, this.camera);
  }
}

const sketch = new Sketch({
  dom: document.getElementById("container"),
});
sketch.init().catch(console.error);
