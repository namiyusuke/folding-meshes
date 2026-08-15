import * as THREE from "three/webgpu";
import { uv, texture, mix, uniform, float } from "three/tsl";

const scene = new THREE.Scene();
const renderer = new THREE.WebGPURenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x333333, 1);
document.getElementById("c").appendChild(renderer.domElement);

const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 100);
camera.position.z = 3;

const loader = new THREE.TextureLoader();
await renderer.init();

const t1 = loader.load("/t1.jpg");
const t2 = loader.load("/t2.avif");
[t1, t2].forEach((t) => (t.colorSpace = THREE.SRGBColorSpace));

const uOne = uniform(1);
const uHalf = uniform(0.5);

const cases = [
  ["tex2 only", texture(t2, uv())],
  ["mix uniform(1)", mix(texture(t1, uv()), texture(t2, uv()), uOne)],
  ["mix float(1)", mix(texture(t1, uv()), texture(t2, uv()), float(1))],
  ["mix uniform(.5)", mix(texture(t1, uv()), texture(t2, uv()), uHalf)],
];

cases.forEach(([label, node], i) => {
  const m = new THREE.MeshBasicNodeMaterial();
  m.colorNode = node;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
  mesh.position.x = (i - 1.5) * 1.1;
  scene.add(mesh);
  console.log(i, label);
});

renderer.setAnimationLoop(() => renderer.render(scene, camera));
