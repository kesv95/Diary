import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.182.0/build/three.module.js";

function installMemoWind() {
  const root = document.querySelector("#entry-dialog");
  const sheet = root?.querySelector(".memo-sheet");
  const page = root?.closest(".page");
  if (!root || !sheet || !page) {
    window.addEventListener("memo-sheet-ready", installMemoWind, { once: true });
    return;
  }

  const canvas = document.createElement("canvas");
  canvas.className = "memo-stage";
  canvas.setAttribute("aria-hidden", "true");
  root.prepend(canvas);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "low-power" });
  } catch {
    return; // WebGL을 지원하지 않아도 HTML 메모 기능은 그대로 사용할 수 있다.
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();

  let camera;
  let paper;
  let shadow;
  let geometry;
  let originalPositions;
  let animation;

  function createPaperTexture() {
    const textureCanvas = document.createElement("canvas");
    textureCanvas.width = 512;
    textureCanvas.height = 512;
    const ctx = textureCanvas.getContext("2d");
    const paperStyle = getComputedStyle(sheet);
    const base = ctx.createLinearGradient(0, 0, 512, 512);
    base.addColorStop(0, paperStyle.getPropertyValue("--memo-tone-top").trim());
    base.addColorStop(0.54, paperStyle.getPropertyValue("--memo-tone-mid").trim());
    base.addColorStop(1, paperStyle.getPropertyValue("--memo-tone-bottom").trim());
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 512, 512);
    for (const [x, y, radius, color] of [
      [51, 61, 195, paperStyle.getPropertyValue("--memo-stain-left").trim()],
      [471, 440, 190, paperStyle.getPropertyValue("--memo-stain-right").trim()],
    ]) {
      const stain = ctx.createRadialGradient(x, y, 2, x, y, radius);
      stain.addColorStop(0, color);
      stain.addColorStop(1, "rgba(122, 86, 43, 0)");
      ctx.fillStyle = stain;
      ctx.fillRect(0, 0, 512, 512);
    }
    ctx.strokeStyle = paperStyle.getPropertyValue("--memo-fiber").trim();
    ctx.lineWidth = 1;
    for (let y = 0; y < 512; y += 4) {
      ctx.beginPath();
      ctx.moveTo(12, y);
      ctx.lineTo(500, y);
      ctx.stroke();
    }
    ctx.strokeStyle = paperStyle.getPropertyValue("--memo-weave").trim();
    for (let x = 0; x < 512; x += 7) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 512);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.1;
    for (let i = 0; i < 9000; i += 1) {
      const shade = Math.random() > 0.5 ? 70 : 248;
      ctx.fillStyle = `rgba(${shade}, ${shade * 0.78}, ${shade * 0.48}, .35)`;
      ctx.fillRect(Math.random() * 512, Math.random() * 512, 1, 1);
    }
    ctx.globalAlpha = 1;
    return new THREE.CanvasTexture(textureCanvas);
  }

  function createShadowTexture() {
    const shadowCanvas = document.createElement("canvas");
    shadowCanvas.width = 128;
    shadowCanvas.height = 128;
    const ctx = shadowCanvas.getContext("2d");
    const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    gradient.addColorStop(0, "rgba(35, 20, 8, .48)");
    gradient.addColorStop(1, "rgba(35, 20, 8, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(shadowCanvas);
  }

  function resizeAndBuildMesh() {
    const pageRect = page.getBoundingClientRect();
    const sheetRect = sheet.getBoundingClientRect();
    const width = Math.max(1, pageRect.width);
    const height = Math.max(1, pageRect.height);
    const cardWidth = Math.max(1, sheetRect.width);
    const cardHeight = Math.max(1, sheetRect.height);

    renderer.setSize(width, height, false);
    camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 2200);
    camera.position.z = 1100;
    camera.lookAt(0, 0, 0);

    if (geometry) geometry.dispose();
    if (paper) {
      scene.remove(paper);
      paper.material.dispose();
    }
    if (shadow) {
      scene.remove(shadow);
      shadow.geometry.dispose();
      shadow.material.dispose();
    }

    geometry = new THREE.PlaneGeometry(cardWidth, cardHeight, 160, 48);
    originalPositions = geometry.attributes.position.array.slice();
    const material = new THREE.MeshBasicMaterial({
      map: createPaperTexture(),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1,
    });
    paper = new THREE.Mesh(geometry, material);
    paper.renderOrder = 2;
    scene.add(paper);

    shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(cardWidth * 1.2, cardHeight * 1.16),
      new THREE.MeshBasicMaterial({ map: createShadowTexture(), transparent: true, depthWrite: false }),
    );
    shadow.position.z = -18;
    shadow.renderOrder = 1;
    scene.add(shadow);

    const centerX = sheetRect.left + sheetRect.width / 2 - pageRect.left - width / 2;
    const centerY = pageRect.top + height / 2 - sheetRect.top - sheetRect.height / 2;
    const startX = centerX + width / 2 - cardWidth / 2 - 10;
    return { width, height, cardWidth, centerX, centerY, startX };
  }

  function draw(state, dimensions) {
    const positions = geometry.attributes.position.array;
    const progress = THREE.MathUtils.clamp(state.progress, 0, 1);
    const time = performance.now() * 0.0022;
    const width = dimensions.cardWidth;
    const halfWidth = width / 2;
    const innerRadius = 6.2;
    const paperThickness = 0.66;

    for (let i = 0; i < positions.length; i += 3) {
      const u = (originalPositions[i] + halfWidth) / width;
      const v = originalPositions[i + 1];
      const phase = u * 11 - time + v * 0.018;
      const gust = Math.sin(Math.PI * progress) * state.wind;
      const flutter = Math.sin(phase) * Math.sin(v * 0.026 + time * 0.7) * gust;
      let x;
      let z;

      if (u <= progress) {
        x = halfWidth - progress * width + u * width + Math.sin(v * 0.012 + time) * flutter * 1.2;
        z = flutter * 4.4 + Math.sin(phase * 0.56) * gust * 2.8;
      } else {
        const woundLength = (u - progress) * width;
        const radius = Math.sqrt(innerRadius ** 2 + woundLength * paperThickness / Math.PI);
        const angle = (radius - innerRadius) * 2 * Math.PI / paperThickness;
        x = halfWidth + radius * Math.sin(angle) + flutter * 0.65;
        z = radius * (1 - Math.cos(angle)) + flutter * 1.2;
      }

      positions[i] = x;
      positions[i + 1] = v + flutter * 2.2;
      positions[i + 2] = z;
    }

    geometry.attributes.position.needsUpdate = true;
    geometry.computeVertexNormals();
    paper.material.opacity = state.alpha;
    paper.position.set(state.x, dimensions.centerY, 0);
    shadow.position.set(state.x + 5, dimensions.centerY - 5, -18);
    shadow.scale.set(1 + (1 - progress) * 0.08, 1, 1);
    renderer.render(scene, camera);
  }

  function reset() {
    animation?.kill();
    animation = null;
    canvas.style.visibility = "hidden";
    sheet.style.opacity = "";
    sheet.style.clipPath = "none";
    sheet.style.setProperty("--roll", "0");
  }

  window.playMemoUnroll = () => {
    if (!window.gsap || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dimensions = resizeAndBuildMesh();
    const state = {
      progress: 0,
      x: dimensions.startX,
      wind: 0.28,
      alpha: 1,
    };
    sheet.style.opacity = "0";
    canvas.style.visibility = "visible";
    draw(state, dimensions);

    animation?.kill();
    animation = window.gsap.timeline({
      onUpdate: () => draw(state, dimensions),
      onComplete: () => {
        animation = window.gsap.to(sheet, {
          opacity: 1,
          duration: 0.28,
          ease: "power1.out",
          onComplete: () => {
            canvas.style.visibility = "hidden";
            sheet.style.opacity = "";
            animation = null;
          },
        });
      },
    })
      .to(state, { progress: 0.22, x: dimensions.startX * 0.82, wind: 0.34, duration: 0.95, ease: "power1.in" })
      .to(state, { progress: 0.84, x: dimensions.centerX + dimensions.startX * 0.13, wind: 0.24, duration: 1.48, ease: "power1.out" })
      .to(state, { progress: 1, x: dimensions.centerX, wind: 0.04, duration: 1.02, ease: "power2.out" })
      .to(state, { alpha: 0, duration: 0.32, ease: "power1.out" }, "-=0.24");
  };
  window.cancelMemoUnroll = reset;
}

installMemoWind();
