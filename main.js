import * as THREE from "three/webgpu";
import { uv, texture, mix, uniform ,Fn,vec4, textureLoad, positionLocal,vec2,vec3,sin,rotate,pow,smoothstep,frontFacing,float} from "three/tsl";
import GUI from "lil-gui";
const t0 = "/t0.avif";
const t1 = "/t1.jpg";
const t2 = "/t2.avif";
// 背景に流すテキスト。textures と同じ並び（[t0, t1]）で対応させる
const BG_TEXTS = ["FOLDING MESHES", "WEBGPU × TSL"];
import { easeInOutCubic, easeOutQuad } from 'tsl-easings';
import { smootherstep } from "three/src/math/MathUtils.js";

// progress(0..1) のタイムラインから [start,end] の区間だけを 0..1 に切り出す。
// 区間外は clamp されるので「その段階が始まる前 / 終わった後」は止まったままになる
const stage = (p, start, end) => p.sub(start).div(end - start).clamp(0, 1);
const Z_TRAVEL = .5; // 段階2でカメラ側へ寄る距離
const BG_Z = -2; // 背景テキスト板の奥行き
const BG_ROWS = 6; // 画面を縦に何段のテキストで埋めるか

// テキストを横一列に敷き詰めた帯を作る。
// キャンバス幅を「1文字送り(step)の整数倍」にしておくと、RepeatWrapping で
// 右端と左端がぴったり繋がるので、UV をずらすだけで無限ループのマーキーになる
const makeTextTexture = (text, { height = 256, fontSize = 170, gap = 140 } = {}) => {
  const ctx = document.createElement("canvas").getContext("2d");
  const font = `700 ${fontSize}px "Helvetica Neue", Arial, sans-serif`;
  ctx.font = font;
  const step = Math.ceil(ctx.measureText(text).width + gap);
  const count = Math.max(1, Math.round(2048 / step));

  const canvas = ctx.canvas;
  canvas.width = step * count;
  canvas.height = height;
  ctx.font = font; // canvas のリサイズで 2D コンテキストの状態はリセットされる
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  for (let i = 0; i < count; i++) ctx.fillText(text, i * step, height / 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.aspect = canvas.width / canvas.height; // 板に貼るときの歪み補正に使う
  return tex;
};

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
    this.camera.position.set(0, 0, 1.5);

    this.isPlaying = true;
    this.time = 0;

    this.loader = new THREE.TextureLoader();
    // texMix 0 = t0 / 1 = t1。この2枚を行き来させて自動でクロスフェードする
    this.textures = [this.loader.load(t0), this.loader.load(t1)];
    this.textures.forEach((t) => (t.colorSpace = THREE.SRGBColorSpace));

    // NodeMaterial に material.uniforms は無いので TSL の uniform ノードで持つ
    this.uniforms = {
      time: uniform(0),
      progress: uniform(0),
      texMix: uniform(0),
      resolution: uniform(new THREE.Vector4()),
      textRepeat: uniform(new THREE.Vector2(1, 1)), // 各テキストの横方向のタイル数(x=t0用, y=t1用)
      textSpeed: uniform(0.05),
      textOpacity: uniform(0.35),
    };
    this.settings = {
      progress: 0,
      autoFade: true,
      fadeHold: 2000,
      fadeDuration: 1200,
      textSpeed: 0.05,
      textOpacity: 0.35,
    };
    this.anim = null; // ボタン押下中のトゥイーン状態
    this.fadeAnim = null; // テクスチャ切り替えのトゥイーン状態
    this.nextFadeAt = 0; // 次にフェードを始める時刻（performance.now 基準）
  }

  // WebGPU のデバイス取得は非同期なので constructor から分離する
  async init() {
    await this.renderer.init();
    this.addObjects();
    this.addBackground();
    this.resize();
    this.setupResize();
    this.setupGUI();
    this.setupPointer();
    this.scheduleNextFade();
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
    this.autoFadeCtrl = this.gui
      .add(this.settings, "autoFade")
      .onChange(() => this.scheduleNextFade());
    this.gui.add(this.settings, "fadeHold", 0, 8000, 100); // 次のフェードまでの待ち時間(ms)
    this.gui.add(this.settings, "fadeDuration", 100, 5000, 100); // フェードにかける時間(ms)

    const bg = this.gui.addFolder("背景テキスト");
    bg.add(this.settings, "textSpeed", 0, 0.3, 0.005)
      .onChange((v) => (this.uniforms.textSpeed.value = v));
    bg.add(this.settings, "textOpacity", 0, 1, 0.01)
      .onChange((v) => (this.uniforms.textOpacity.value = v));
  }

  // 次にフェードを始める時刻を予約する
  scheduleNextFade() {
    this.nextFadeAt = performance.now() + this.settings.fadeHold;
  }

  // texMix を 0 ↔ 1 で往復させて t0 / t1 をクロスフェードし続ける。
  // 折りたたみ(progress)とは独立しているので、メッシュの挙動には一切影響しない
  updateTextureFade() {
    if (!this.fadeAnim) {
      if (!this.settings.autoFade) return;
      if (performance.now() < this.nextFadeAt) return;
      this.fadeAnim = {
        from: this.uniforms.texMix.value,
        to: this.uniforms.texMix.value < 0.5 ? 1 : 0,
        start: performance.now(),
        duration: this.settings.fadeDuration,
      };
      return;
    }

    const { from, to, start, duration } = this.fadeAnim;
    const t = Math.min((performance.now() - start) / duration, 1);
    const eased = t * t * (3 - 2 * t); // smoothstep。等速だと切り替わりの頭と尻が目立つ
    this.uniforms.texMix.value = from + (to - from) * eased;
    if (t === 1) {
      this.fadeAnim = null;
      this.scheduleNextFade();
    }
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
      // 一度クリックされたら自動フェードは打ち切り。以降のテクスチャは固定
      this.settings.autoFade = false;
      this.autoFadeCtrl?.updateDisplay();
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
    this.layoutBackground();
  }

  // 背景テキストの板を、BG_Z の位置で画面いっぱいに広がるサイズへ合わせる
  layoutBackground() {
    if (!this.bg) return;
    const dist = this.camera.position.z - BG_Z;
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * dist;
    const w = h * this.camera.aspect;
    this.bg.scale.set(w, h, 1);

    // 1タイルの縦幅は h/BG_ROWS。文字が伸び縮みしないよう、横のタイル数を
    // 板のアスペクトとテキスト帯のアスペクトから逆算する
    const repeat = this.uniforms.textRepeat.value;
    repeat.x = ((w / h) * BG_ROWS) / this.bgTextures[0].aspect;
    repeat.y = ((w / h) * BG_ROWS) / this.bgTextures[1].aspect;
  }

  addBackground() {
    this.bgTextures = BG_TEXTS.map((t) => makeTextTexture(t));
    const { time, texMix, textRepeat, textSpeed, textOpacity } = this.uniforms;
    const [mapA, mapB] = this.bgTextures;

    // 段ごとに流れる向きを反転させる。row が偶数なら +1、奇数なら -1
    const strip = (map, repeatX) => {
      const grid = vec2(uv().x.mul(repeatX), uv().y.mul(BG_ROWS));
      const dir = float(1).sub(grid.y.floor().mod(2).mul(2));
      return texture(map, vec2(grid.x.add(time.mul(textSpeed).mul(dir)), grid.y));
    };

    const color = mix(strip(mapA, textRepeat.x), strip(mapB, textRepeat.y), texMix);

    const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    material.colorNode = color.rgb; // alpha は opacityNode 側で扱うので rgb だけ渡す
    material.opacityNode = color.a.mul(textOpacity);

    this.bg = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
    this.bg.position.z = BG_Z;
    this.scene.add(this.bg);
  }

  addObjects() {
    this.material = new THREE.MeshBasicNodeMaterial({
      color:0xff000000,
      side:THREE.DoubleSide,
      wireframe:false
    });
    // uniform() は呼ぶたびに別ノードになるので、必ず this.uniforms の実体を使う
    const { time, progress, texMix } = this.uniforms;
    const [mapA, mapB] = this.textures;
     this.material.colorNode=Fn(()=>{
      // 裏面は鏡像になるので、回転軸(X)に対応する v を反転して向きを揃える
      let backUv = vec2(uv().x, uv().y.oneMinus());
      let finalUv = frontFacing.select(uv(), backUv);
      // t0 → t1 を texMix でクロスフェード。表裏どちらの面でも同じ絵になる
      return mix(texture(mapA, finalUv), texture(mapB, finalUv), texMix);
    //  return positionLocal;
     })();
     this.material.positionNode=Fn(()=>{
      let pos = positionLocal.toVar();
      let center = vec3(0,0,.5);

      // --- 段階1: 折りたたみ（X軸まわりの回転） progress 0.0 → 0.55 ---
      let pFold = stage(progress, 0.0, 1);
      let offset = uv().y.add(uv().x).mul(0.4).clamp(0,1);
      // offset で頂点ごとに遅延させた 0..1 のランプ。このままだと両端が折れ線になるので
      // ランプ自体にもイージングをかけて、各頂点の折れ始め/折れ終わりを滑らかにする
      let ramp = easeOutQuad(pFold).sub(pow(offset.mul(0.4),2)).div(0.6).clamp(0,1);
      let smoothProgress = easeInOutCubic(ramp);
      pos = rotate(pos.sub(center),vec3(smoothProgress.mul(-3.1415),0.0,0.0));

      // --- 段階2: z 方向にカメラへ寄る progress 0.45 → 1.0 ---
      // 段階1と 0.1 だけ重ねて、回転の終わりと移動の始まりを繋ぐ（完全に分けると間が空いて見える）
      // let pMove = easeInOutCubic(stage(progress, 0.45, 1.0));
      // pos = pos.add(vec3(0, 0, pMove.mul(Z_TRAVEL)));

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
    this.updateTextureFade();
    this.renderer.render(this.scene, this.camera);
  }
}

const sketch = new Sketch({
  dom: document.getElementById("container"),
});
sketch.init().catch(console.error);
