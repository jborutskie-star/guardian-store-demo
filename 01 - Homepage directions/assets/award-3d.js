// The ten-year award, rendered live: a black glass spire on a base, standing on a display block.
// A concept piece, not a real product. Falls back to the photo in the figure if WebGL is missing.
import * as THREE from 'three';
import { RoundedBoxGeometry } from './vendor/three/RoundedBoxGeometry.js';

const DISPLAY = '"Oswald", "Arial Narrow", sans-serif';
const SANS = '"Public Sans", system-ui, sans-serif';
const ten = document.getElementById('ten');
const fig = ten && ten.querySelector('.ten-award');
if (fig && ten.dataset.award === 'plinth') start().catch(() => {});

async function start() {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(studio(), 0.02).texture;

  // A spot from above and right: the block falls off toward the floor and the award casts onto it.
  const key = new THREE.SpotLight(0xffffff, 130, 0, 0.42, 0.85, 2);
  key.position.set(2, 7, 4.5);
  key.target.position.set(0, 1.1, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.radius = 4;
  key.shadow.bias = -0.0005;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight(0xff2a2a, 2.5); // Guardian red catching the glass edges from behind
  rim.position.set(-4, 2, -6);
  scene.add(rim);

  const glass = new THREE.MeshPhysicalMaterial({ color: 0x060607, roughness: 0.03, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04 });
  const stone = new THREE.MeshPhysicalMaterial({ color: 0x0b0b0c, roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.2 });
  const block = new THREE.MeshPhysicalMaterial({ color: 0x2a2b30, roughness: 0.55, clearcoat: 0.3, clearcoatRoughness: 0.35 });

  // Display block: its top is y = 0, and it runs past the bottom of the frame like the band's floor.
  const plinth = new THREE.Mesh(new RoundedBoxGeometry(1.66, 3, 1.1, 3, 0.035), block);
  plinth.position.y = -1.5;
  plinth.receiveShadow = true;
  scene.add(plinth);

  const award = new THREE.Group();
  scene.add(award);

  const base = new THREE.Mesh(new RoundedBoxGeometry(1.42, 0.46, 0.66, 4, 0.04), stone);
  base.position.y = 0.23;
  base.castShadow = true;
  award.add(base);

  // A thin brushed-steel collar between the base and the glass.
  const steel = new THREE.MeshPhysicalMaterial({ color: 0xc9ccd2, metalness: 1, roughness: 0.28 });
  const collar = new THREE.Mesh(new RoundedBoxGeometry(1.06, 0.05, 0.42, 2, 0.015), steel);
  collar.position.y = 0.485;
  collar.castShadow = true;
  award.add(collar);

  // Spire: an asymmetric blade, extruded with a bevel so the edges catch light.
  const s = new THREE.Shape();
  s.moveTo(-0.44, 0); s.lineTo(0.44, 0); s.lineTo(0.37, 2.3); s.lineTo(0.02, 2.95); s.lineTo(-0.37, 2.02); s.closePath();
  const depth = 0.22, bevel = 0.05;
  const spireGeo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 6, curveSegments: 1 });
  spireGeo.translate(0, 0, -depth / 2);
  const spire = new THREE.Mesh(spireGeo, glass);
  spire.position.y = 0.51;
  spire.castShadow = true;
  award.add(spire);

  await Promise.all([
    document.fonts.load('900 200px "Oswald"'),
    document.fonts.load('700 40px "Public Sans"'),
  ]);
  const logo = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'assets/logo/guardian-stacked-on-dark.png'; });

  const front = depth / 2 + bevel + 0.002;
  const face = print(0.76, 1.5, 512, (g, w, h) => {
    const lw = w * 0.86, lh = lw * logo.height / logo.width;
    g.drawImage(logo, (w - lw) / 2, 0, lw, lh);
    g.textAlign = 'center';
    g.fillStyle = '#fff';
    g.font = `900 290px ${DISPLAY}`;
    g.fillText('10', w / 2, lh + 255);
    g.font = `900 104px ${DISPLAY}`;
    spaced(g, 'YEARS', w / 2, lh + 355, 8);
    g.fillStyle = '#ff4a4f';
    g.font = `700 40px ${SANS}`;
    spaced(g, '2017 TO 2027', w / 2, lh + 418, 6);
  });
  face.position.set(0, 1.41, front);
  award.add(face);

  const line = print(1.36, 0.14, 1024, (g, w, h) => {
    g.fillStyle = '#e4e6ea';
    g.font = `700 58px ${SANS}`;
    spaced(g, 'TOWING · RECOVERY · TRANSPORTATION', w / 2, h * 0.7, 2);
  });
  line.position.set(0, 0.23, 0.332);
  award.add(line);

  const camera = new THREE.PerspectiveCamera(23, 3 / 7, 0.1, 50);
  camera.position.set(0, 2.0, 10.5);
  camera.lookAt(0, 1.5, 0);

  canvas.setAttribute('aria-hidden', 'true');
  fig.append(canvas);
  fig.classList.add('is-3d');

  const size = () => {
    const w = fig.clientWidth, h = fig.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  // A slow turn while the band is on screen; still under reduced motion.
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false, raf = 0, last = 0;
  const t0 = performance.now();
  const draw = (now = last || t0) => {
    last = now;
    award.rotation.y = still.matches ? -0.32 : -0.32 + Math.sin((now - t0) / 2600) * 0.42;
    renderer.render(scene, camera);
  };
  const loop = (now) => { draw(now); raf = visible && !still.matches ? requestAnimationFrame(loop) : 0; };
  const resume = () => { if (visible && !raf) raf = requestAnimationFrame(loop); else draw(); };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; resume(); }).observe(fig);
  still.addEventListener('change', resume);
  new ResizeObserver(() => { size(); draw(); }).observe(fig);
  canvas.addEventListener('webglcontextlost', () => fig.classList.remove('is-3d')); // the photo comes back
  size();
  draw();

  // A flat printed panel: draws on a 2D canvas at `px` pixels per world unit of width.
  function print(w, h, px, paint) {
    const c = document.createElement('canvas');
    c.width = Math.round(w * px * 2); c.height = Math.round(h * px * 2);
    const g = c.getContext('2d');
    g.scale(2, 2);
    paint(g, c.width / 2, c.height / 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, toneMapped: false }));
  }
}

// A dark product studio for reflections: tall softboxes left and right, a strip above, red behind.
function studio() {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.BoxGeometry(30, 30, 30), new THREE.MeshBasicMaterial({ color: 0x0c0c0e, side: THREE.BackSide })));
  const panel = (w, h, rgb, x, y, z) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 1.5, 0);
    env.add(m);
  };
  panel(2.5, 9, [6, 6, 6], -7, 2, 5);
  panel(1.5, 9, [2.5, 2.5, 2.6], 7, 2, 3);
  panel(10, 1.2, [3, 3, 3], 0, 9, 1);
  panel(1, 12, [9, 9, 9], -2, 1, 9); // in front: the streak that slides across the face as it turns
  panel(8, 2.5, [1.2, 0.07, 0.07], 0, 5.5, -9);
  return env;
}

function spaced(g, text, cx, y, track) {
  const chars = [...text], widths = chars.map((c) => g.measureText(c).width);
  let x = cx - (widths.reduce((a, b) => a + b, 0) + track * (chars.length - 1)) / 2;
  g.textAlign = 'left';
  chars.forEach((c, i) => { g.fillText(c, x, y); x += widths[i] + track; });
  g.textAlign = 'center';
}
