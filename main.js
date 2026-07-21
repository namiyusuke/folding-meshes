import * as THREE from "three";
import vertex from "./shader/vertex.glsl";
import fragment from "./shader/fragment.glsl";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DRACOLoader, GLTFLoader, WebGL } from "three/examples/jsm/Addons.js";
import GUI from "lil-gui";
const model = "/face.glb";

export default class Sketch {
  constructor(options) {
    this.scene = new THREE.Scene();

    this.container = options.dom;
    this.width = this.container.offsetWidth;
    this.height = this.container.offsetHeight;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(this.width, this.height);
    this.renderer.setClearColor(0xeeeeee, 1);
    this.container.appendChild(this.renderer.domElement);

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
    this.gltf = new GLTFLoader();
    this.gltf.setDRACOLoader(this.dracoLoader);

    this.camera = new THREE.PerspectiveCamera(70, this.width / this.height, 0.01, 1000);
    this.camera.position.set(0, 0, 2);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);

    this.isPlaying = true;
    this.time = 0;

    this.sourceRenderTarget= new THREE.WebGLRenderTarget(this.width,this.height);
    this.renderTarget1= new THREE.WebGLRenderTarget(this.width,this.height);
    this.renderTarget2= new THREE.WebGLRenderTarget(this.width,this.height);

    this.setupSetting();
    this.setPostProcessing();
    this.addObjects();
    this.resize();
    this.setupResize();
    this.render();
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

    this.material.uniforms.resolution.value.set(
      this.width,
      this.height,
      1 / this.width,
      1 / this.height
    );
  }

  addObjects() {
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: {
        time: { value: 0 },
        resolution: { value: new THREE.Vector4() },
        mosaic: { value: this.setting.mosaic },
        progress: { value: this.setting.progress },
        triScale: { value: this.setting.triScale },

      },
      vertexShader: vertex,
      fragmentShader: fragment,
    });

    this.geometry = new THREE.PlaneGeometry(1, 1, 1, 1);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    // this.scene.add(this.mesh);
    this.gltf.load(model, (gltf) => {
      const root = gltf.scene;
      root.traverse((child) => {
        if (child.isMesh) {
          child.material =this.material;
          this.model = child.geometry.toNonIndexed()
          this.model.center()
        let pos = this.model.attributes.position.array;
        let centers = [];
        for (let i = 0; i < pos.length; i += 9) {
          let centerX = (pos[i]+ pos[i + 3] + pos[i + 6]) / 3;
          let centerY = (pos[i + 1] + pos[i + 4] + pos[i + 7]) / 3;
          let centerZ = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
          centers.push(centerX, centerY, centerZ);
          centers.push(centerX, centerY, centerZ);
          centers.push(centerX, centerY, centerZ);
          }
         this.model.setAttribute("center", new THREE.BufferAttribute(new Float32Array(centers), 3))
         child.geometry = this.model
        }
      });
      // モデルの中心を原点に合わせる
      const box = new THREE.Box3().setFromObject(root);
      const center = box.getCenter(new THREE.Vector3());
      root.position.sub(center);

      // 中心合わせ後にラップして拡縮（ピボットを保つ）
      this.modelGroup = new THREE.Group();
      this.modelGroup.add(root);
      this.modelGroup.scale.set(0.1, 0.1, 0.1);
      this.scene.add(this.modelGroup);
    });
  }
  setPostProcessing(){
    this.orthoCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);
    this.orthoCamera.position.z=1
    this.orthoScene=new THREE.Scene()
    this.postMaterial=new THREE.ShaderMaterial({
      uniforms:{
        current:{ value:null },
        prev:{ value:null },
        start: { value: this.setting.start },
        time:{value :this.time},
        translate:{value:this.setting.translate }
      },
      vertexShader:/* glsl */`
        varying vec2 vUv;
        void main(){
          vUv = uv;
          gl_Position = vec4(position, 1.0);
        }
      `,
      fragmentShader:/* glsl */`
        uniform sampler2D current;
        uniform sampler2D prev;
        varying vec2 vUv;
        uniform float time;
        uniform float translate;
        uniform float start;
        void main(){
          float PI = 3.14169;
          vec2 uv =vUv;
          uv -= vec2(0.5);
          uv *= vec2(2.,1.);
          uv /= 2.;
          uv.y += translate;
          uv.x += sin(uv.y * PI * 4. + time * .3 ) * .1;
          uv.x += sin(uv.y * PI * 16. + time * .3 ) * .1;

          uv += vec2(0.5);
          uv=mix(vUv ,uv,start);
          vec4 currentColor = texture2D(current ,uv);
          vec4 prevColor = texture2D(prev ,vUv);
          vec4 color = vec4(mix(prevColor.rgb, currentColor.rgb, 0.1), 1.);

          gl_FragColor = color;
        }
      `,
    })
    this.postQuad=new THREE.Mesh(
      new THREE.PlaneGeometry(2,2),
      this.postMaterial
    )
    this.orthoScene.add(this.postQuad)
    this.finalScene=new THREE.Scene();
    this.finalQuad =new THREE.Mesh(
      new THREE.PlaneGeometry(2,2),
      new THREE.MeshBasicMaterial({
        color :0xffffff,
        map:this.renderTarget1.texture
      })
    )
    this.finalScene.add(this.finalQuad);
  }
  render() {
    if (!this.isPlaying) return;
    this.time += 0.05;
    // if (this.modelGroup) {
    //   this.modelGroup.position.x = .5 * Math.sin(this.time * .6);
    // }
    this.material.uniforms.time.value = this.time;
    this.postMaterial.uniforms.time.value = this.time;
    requestAnimationFrame(this.render.bind(this));
    //this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(this.sourceRenderTarget);
    this.renderer.render(this.scene,this.camera);
    this.postMaterial.uniforms.current.value = this.sourceRenderTarget.texture;
    this.postMaterial.uniforms.prev.value = this.renderTarget2.texture;
    this.renderer.setRenderTarget(this.renderTarget1);
    this.renderer.render(this.orthoScene,this.orthoCamera);
    this.finalQuad.material.map=this.renderTarget1.texture;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.finalScene, this.orthoCamera);
    let temp = this.renderTarget1;
    this.renderTarget1 = this.renderTarget2;
    this.renderTarget2 = temp;
  }
  setupSetting(){
    this.setting={
      progress:0,
      triScale:1,
      start:0,
      translate:0
    }
    this.gui=new GUI();
    this.gui.add(this.setting,"progress",0,1,0.01).onChange((val)=>{
      this.material.uniforms.progress.value=val;
    });
    this.gui.add(this.setting,"triScale",0,3,0.01).onChange((val)=>{
      this.material.uniforms.triScale.value=val;
    });
    this.gui.add(this.setting,"start",0.,1.).onChange((val)=>{
      this.postMaterial.uniforms.start.value=val;
    });
    this.gui.add(this.setting,"translate",0.,1.).onChange((val)=>{
      this.postMaterial.uniforms.translate.value=val;
         console.log(this.postMaterial.uniforms.translate.value)
    });

  }
}

new Sketch({
  dom: document.getElementById("container"),
});
