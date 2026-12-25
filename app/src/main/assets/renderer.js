/* =============================================================
   renderer.js — Validated Apple iTunes 10.7 Cover Flow Three.js
   renderer for NaviGlass Android WebView.

   Powered by coverflow-engine.js:
     - Exact dual-rate exponential animation (0.4^(15*dt) yaw,
       0.7^(15*dt) / 0.4^(15*dt) x & z, 8-sample EMA dtSmooth)
     - Normalized iTunes 10.7 side-cover perspective (+/-60 deg,
       97% outer front height, ~66.8% inner height, ~60% visible
       width on slot +/-1, ~13.9% fan-out step, 0 px reflection)
     - Stack-safe outside-in painter's order (eliminates cover
       order inversions and centre-cover clipping on fast sweeps)
     - Bright visible side stacks with gentle extreme-outer-edge fade
     - Zero-draw idle when settled and visibilitychange suspension
   ============================================================= */

import {
    COVERFLOW_CONSTANTS,
    CoverFlowEngine,
    computeCoverFlowLayout,
    getThreeCameraParams,
} from "./coverflow-engine.js";

const TEX_SIZE = 512;
const COVER_WIDTH_SYNC_ROT_EPS = 0.06;
const COVER_WIDTH_SYNC_X_EPS = 0.02;

let scene = null;
let camera = null;
let webglRenderer = null;
let engine = null;
let currentLayout = null;
let defaultYOffsetWorld = 0.0;
let yOffsetDeltaWorld = 0.0;
let captionReserveHeightPx = null;

let frameId = 0;
let lastFrameTimeMs = 0;

let defaultTexture = null;
let sharedQuadGeometry = null;
let sharedReflectionGeometry = null;

const slideCards = new Map();
let albumTextures = [];
let coverBounds = null;
let _container = null;
let _onSnap = null;
let resizeTimerId = 0;

const textureCache = new Map();
const coverMetricsCorners = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
];

document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
        _stopLoop();
    } else if (engine?.animating) {
        _startLoop();
    } else if (webglRenderer && scene && camera) {
        _renderScene();
    }
});

export function initScene(container) {
    if (webglRenderer) {
        _container = container;
        return;
    }

    _container = container;
    scene = new THREE.Scene();

    const width = container.clientWidth || 1;
    const height = container.clientHeight || 1;

    currentLayout = _computeLayoutForViewport(width, height);
    yOffsetDeltaWorld = defaultYOffsetWorld;

    const cam = getThreeCameraParams(currentLayout);
    camera = new THREE.PerspectiveCamera(cam.fov, cam.aspect, cam.near, cam.far);
    _applyCamera(currentLayout);

    webglRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    webglRenderer.setSize(width, height);
    webglRenderer.outputEncoding = THREE.sRGBEncoding;
    webglRenderer.sortObjects = true;
    webglRenderer.domElement.style.cursor = "grab";
    webglRenderer.domElement.style.touchAction = "none";
    container.appendChild(webglRenderer.domElement);

    defaultTexture = _createFallbackTexture();
    sharedQuadGeometry = new THREE.PlaneGeometry(1, 1);
    sharedReflectionGeometry = _createReflectionGeometry();

    engine = new CoverFlowEngine(currentLayout, 0);

    const scheduleResize = () => {
        if (resizeTimerId) {
            window.clearTimeout(resizeTimerId);
        }
        resizeTimerId = window.setTimeout(() => {
            resizeTimerId = 0;
            _handleResize(container);
        }, 90);
    };
    window.addEventListener("resize", scheduleResize);
    window.addEventListener("orientationchange", scheduleResize);
    _handleResize(container);
}

export function setAlbumData(textures) {
    if (!scene || !engine) {
        return;
    }
    _stopLoop();
    _destroySlides();

    albumTextures = Array.isArray(textures) ? textures.slice() : [];
    engine.setAlbumCount(albumTextures.length, 0);

    if (albumTextures.length > 0) {
        _syncSlidesFromEngine({ pruneAllOutside: true });
    }
    _renderScene();
    _updateCoverBounds();
}

export function setTextureAtIndex(index, texture) {
    if (index < 0 || index >= albumTextures.length) {
        return;
    }
    const nextTex = texture || defaultTexture;
    albumTextures[index] = nextTex;

    const slide = slideCards.get(index);
    if (slide) {
        slide.applyTexture(nextTex);
        if (!frameId) {
            _renderScene();
        }
    }
}

export function navigateTo(index) {
    if (!engine || !albumTextures.length) {
        return;
    }
    const clamped = _clamp(index, 0, albumTextures.length - 1);
    const prevSelected = engine.selectedIndex;
    engine.setTarget(clamped);

    if (clamped === prevSelected && !engine.animating) {
        _syncSlidesFromEngine({ pruneAllOutside: true });
        _renderScene();
        _updateCoverBounds();
        return;
    }

    _syncSlidesFromEngine({ pruneAllOutside: false });
    _startLoop();
}

export function jumpTo(index) {
    if (!engine || !albumTextures.length) {
        return;
    }
    _stopLoop();
    const clamped = _clamp(index, 0, albumTextures.length - 1);
    engine.jumpTo(clamped);
    _syncSlidesFromEngine({ pruneAllOutside: true });
    _renderScene();
    _updateCoverBounds();
}

export function renderOnce() {
    if (!webglRenderer || !scene || !camera) {
        return;
    }
    if (engine && !engine.animating) {
        _syncSlidesFromEngine({ pruneAllOutside: true });
    }
    _renderScene();
    _updateCoverBounds();
}

export function onSnap(fn) {
    _onSnap = fn;
}

export function getTargetIndex() {
    return engine ? Math.max(0, engine.selectedIndex) : 0;
}

export function getScrollOffset() {
    return engine ? Math.max(0, engine.selectedIndex) : 0;
}

export function getSideCount() {
    return currentLayout ? currentLayout.numSide : COVERFLOW_CONSTANTS.NUM_SIDE_COVERS;
}

export function getCenterCoverMetrics() {
    if (!currentLayout) {
        return {
            width: 0,
            height: 0,
            offsetY: 0,
            defaultOffsetY: 0,
        };
    }
    return {
        width: currentLayout.planeW,
        height: currentLayout.planeH,
        offsetY: currentLayout.centerYWorld + yOffsetDeltaWorld,
        defaultOffsetY: currentLayout.centerYWorld + defaultYOffsetWorld,
    };
}

export function setCaptionReserveHeight(reservePx) {
    const normalized = Number.isFinite(reservePx) && reservePx >= 0 ? Math.round(reservePx) : null;
    if (captionReserveHeightPx === normalized) {
        return false;
    }
    captionReserveHeightPx = normalized;
    if (_container && camera && webglRenderer && engine) {
        _handleResize(_container);
    }
    return true;
}

export function refreshLayout() {
    if (_container && camera && webglRenderer && engine) {
        _handleResize(_container);
        return true;
    }
    return false;
}

export function setNaviGlassPlayerOffsetY(nextOffsetY) {
    if (!Number.isFinite(nextOffsetY) || !currentLayout) {
        return false;
    }
    const nextDelta = _clamp(nextOffsetY - currentLayout.centerYWorld, -1.2, 1.2);
    if (Math.abs(nextDelta - yOffsetDeltaWorld) < 1e-4) {
        return false;
    }
    yOffsetDeltaWorld = nextDelta;
    if (engine) {
        _syncSlidesFromEngine({ pruneAllOutside: !engine.animating });
        _renderScene();
        _updateCoverBounds();
    }
    return true;
}

export function worldToScreenY(worldY) {
    if (!camera || !webglRenderer || !currentLayout) return null;
    const vec = new THREE.Vector3(currentLayout.cameraEyeX, worldY, -currentLayout.centerZWorld);
    vec.project(camera);
    return (-vec.y * 0.5 + 0.5) * webglRenderer.domElement.clientHeight;
}

export function worldToScreenX(worldX) {
    if (!camera || !webglRenderer || !currentLayout) return null;
    const vec = new THREE.Vector3(worldX, currentLayout.centerYWorld + yOffsetDeltaWorld, -currentLayout.centerZWorld);
    vec.project(camera);
    return (vec.x * 0.5 + 0.5) * webglRenderer.domElement.clientWidth;
}

export function getProjectedCenterCoverBounds() {
    if (!camera || !webglRenderer || !currentLayout) {
        return null;
    }
    const rect = webglRenderer.domElement.getBoundingClientRect();
    const viewW = rect.width || currentLayout.viewW;
    const viewH = rect.height || currentLayout.viewH;
    const cx = currentLayout.cameraEyeX;
    const cy = currentLayout.centerYWorld + yOffsetDeltaWorld;
    const cz = -currentLayout.centerZWorld;
    const halfW = currentLayout.planeW * 0.5;
    const halfH = currentLayout.planeH * 0.5;
    const corners = [
        [cx - halfW, cy - halfH],
        [cx + halfW, cy - halfH],
        [cx + halfW, cy + halfH],
        [cx - halfW, cy + halfH],
    ];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 4; i += 1) {
        const pt = coverMetricsCorners[i];
        pt.set(corners[i][0], corners[i][1], cz);
        pt.project(camera);
        const vx = (pt.x * 0.5 + 0.5) * viewW;
        const vy = (-pt.y * 0.5 + 0.5) * viewH;
        minX = Math.min(minX, vx);
        maxX = Math.max(maxX, vx);
        minY = Math.min(minY, vy);
        maxY = Math.max(maxY, vy);
    }
    return {
        left: minX,
        right: maxX,
        top: minY,
        bottom: maxY,
        width: maxX - minX,
        height: maxY - minY,
        centerX: (minX + maxX) / 2,
        centerY: (minY + maxY) / 2,
    };
}

export function getActiveCoverBounds() {
    return coverBounds ? { ...coverBounds } : null;
}

export function loadTexture(url) {
    if (!url) return Promise.resolve(defaultTexture);
    if (textureCache.has(url)) {
        const texture = textureCache.get(url);
        textureCache.delete(url);
        textureCache.set(url, texture);
        return Promise.resolve(texture);
    }

    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";

        img.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = TEX_SIZE;
            canvas.height = TEX_SIZE;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#08080f";
            ctx.fillRect(0, 0, TEX_SIZE, TEX_SIZE);
            const ratio = Math.min(TEX_SIZE / img.width, TEX_SIZE / img.height);
            const width = img.width * ratio;
            const height = img.height * ratio;
            ctx.drawImage(img, (TEX_SIZE - width) / 2, (TEX_SIZE - height) / 2, width, height);

            const tex = new THREE.CanvasTexture(canvas);
            tex.generateMipmaps = false;
            tex.minFilter = THREE.LinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.encoding = THREE.sRGBEncoding;

            textureCache.set(url, tex);
            resolve(tex);
        };

        img.onerror = () => resolve(defaultTexture);
        img.src = url;
    });
}

export function textureFromCanvas(canvas) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.encoding = THREE.sRGBEncoding;
    return tex;
}

export function getDefaultTexture() {
    return defaultTexture;
}

export function retainTextures(urls) {
    for (const [url, texture] of textureCache) {
        if (textureCache.size > Math.max(48, urls.size) && !urls.has(url)) {
            textureCache.delete(url);
            texture.dispose();
        }
    }
}

export function debugRenderState() {
    return {
        scheduled: Boolean(frameId),
        cards: slideCards.size,
        textures: textureCache.size,
    };
}

function _startLoop() {
    if (frameId || !webglRenderer || document.hidden) {
        return;
    }
    lastFrameTimeMs = performance.now();
    frameId = window.requestAnimationFrame(_tick);
}

function _stopLoop() {
    if (!frameId) {
        return;
    }
    window.cancelAnimationFrame(frameId);
    frameId = 0;
}

function _tick(nowMs) {
    frameId = 0;
    if (!webglRenderer || !engine) {
        return;
    }
    const dtSec = lastFrameTimeMs > 0 ? (nowMs - lastFrameTimeMs) / 1000.0 : COVERFLOW_CONSTANTS.ANIM_TIMER_INTERVAL_SEC;
    lastFrameTimeMs = nowMs;

    const stillMoving = engine.step(dtSec);
    _syncSlidesFromEngine({ pruneAllOutside: !stillMoving });
    _renderScene();
    _updateCoverBounds();

    if (stillMoving && !document.hidden) {
        frameId = window.requestAnimationFrame(_tick);
    } else if (!stillMoving && _onSnap && engine.selectedIndex >= 0) {
        _onSnap(engine.selectedIndex);
    }
}

function _syncSlidesFromEngine({ pruneAllOutside = false } = {}) {
    if (!scene || !engine || !currentLayout) {
        return;
    }
    const ordered = engine.getOrderedVisibleCovers(yOffsetDeltaWorld);
    const visibleSet = new Set();

    for (let drawIdx = 0; drawIdx < ordered.length; drawIdx += 1) {
        const { albumIndex, transform } = ordered[drawIdx];
        visibleSet.add(albumIndex);

        let slide = slideCards.get(albumIndex);
        if (!slide) {
            slide = new SlideCard(albumIndex, albumTextures[albumIndex] || defaultTexture);
            slideCards.set(albumIndex, slide);
            scene.add(slide);
        }

        slide.visible = true;
        slide.position.set(transform.x, transform.y, transform.z);
        slide.rotation.set(0, transform.rotY, 0);
        slide.updateLayoutAndAppearance(
            transform.planeW,
            transform.planeH,
            transform.alpha,
            drawIdx,
            transform.depthTestMode
        );
    }

    for (const [albumIndex, slide] of Array.from(slideCards.entries())) {
        if (!visibleSet.has(albumIndex)) {
            if (pruneAllOutside || !engine.covers.has(albumIndex) || albumIndex >= albumTextures.length) {
                slide.dispose();
                scene.remove(slide);
                slideCards.delete(albumIndex);
            } else {
                slide.visible = false;
            }
        }
    }
}

function _destroySlides() {
    for (const slide of slideCards.values()) {
        slide.dispose();
        scene.remove(slide);
    }
    slideCards.clear();
}

function _renderScene() {
    if (!scene || !camera || !webglRenderer) {
        return;
    }
    webglRenderer.render(scene, camera);
}

function _isFullscreenPlayerActive() {
    return Boolean(
        document.fullscreenElement ||
            document.webkitFullscreenElement ||
            document.body?.classList.contains("immersive")
    );
}

function _measureTopPlaybackClearancePx(safeH, safeW) {
    const portrait = safeH > safeW;
    const fullscreen = _isFullscreenPlayerActive();
    const stripEl = document.getElementById("playbackStrip");
    const rect = stripEl?.getBoundingClientRect();
    const stripH = rect && rect.height > 0 ? Math.round(_clamp(rect.height, 24, 42)) : (portrait ? 34 : 26);
    const topMargin = portrait ? (fullscreen ? 12 : 8) : 4;
    const gap = portrait ? 6 : 4;
    return topMargin + stripH + gap;
}

function _computeDefaultTopShiftWorld(layout, topClearancePx) {
    const f = 1.0 / Math.tan((COVERFLOW_CONSTANTS.FOV_Y_DEG * Math.PI) / 360.0);
    const topYWorld = layout.centerYWorld + layout.planeH * 0.5;
    const ndcTop = ((topYWorld - layout.cameraEyeY) * f) / layout.centerZWorld;
    const defaultTopPx = (1.0 - ndcTop) * 0.5 * layout.viewH;
    const neededDownPx = Math.max(0, topClearancePx - defaultTopPx);
    if (neededDownPx <= 0.5) {
        return 0.0;
    }
    const pxPerWorldY = (layout.viewH * 0.5 * f) / layout.centerZWorld;
    return -(neededDownPx / pxPerWorldY);
}

function _computeLayoutForViewport(width, height) {
    const safeW = Math.max(1, width || 1);
    const safeH = Math.max(1, height || 1);
    const fullscreen = _isFullscreenPlayerActive();

    let controlsOverlayH = 0;
    if (!fullscreen) {
        const controlsEl = document.getElementById("controls");
        if (controlsEl) {
            const rect = controlsEl.getBoundingClientRect();
            const containerBottom = _container?.getBoundingClientRect().bottom ?? safeH;
            if (rect.height > 0 && rect.top < containerBottom) {
                controlsOverlayH = Math.round(containerBottom - rect.top);
            }
        }
    }

    const topClearancePx = _measureTopPlaybackClearancePx(safeH, safeW);
    const ratio = fullscreen ? 19.0 / 30.0 : 2.0 / 3.0;
    const f = 1.0 / Math.tan((COVERFLOW_CONSTANTS.FOV_Y_DEG * Math.PI) / 360.0);
    const centerZ = 1.0 + (COVERFLOW_CONSTANTS.CENTER_Z_UNITS * COVERFLOW_CONSTANTS.Z_RANGE) / COVERFLOW_CONSTANTS.Z_MAX;
    const projectedWidthPerAvailH = (ratio * f) / centerZ;

    let availH;
    if (captionReserveHeightPx != null) {
        const desiredCoverPx = Math.max(96, safeH - topClearancePx - controlsOverlayH - captionReserveHeightPx);
        availH = Math.max(100, Math.floor(desiredCoverPx / projectedWidthPerAvailH));
    } else {
        const baseChrome = fullscreen
            ? Math.max(76, Math.round(safeH * 0.2)) + Math.round(topClearancePx * 0.5)
            : Math.max(COVERFLOW_CONSTANTS.WINDOWED_CHROME_RESERVE_PX, Math.round(safeH * 0.14)) +
              controlsOverlayH +
              Math.round(topClearancePx * 0.65);
        availH = Math.max(100, safeH - baseChrome);
    }

    // In portrait mode, prioritize a larger square cover (94–96% width) rather than showing wider side-cover slivers.
    const widthFill = safeH > safeW ? (fullscreen ? 0.96 : 0.94) : 0.88;
    const maxAvailHForWidth = Math.floor((safeW * widthFill) / projectedWidthPerAvailH);
    if (maxAvailHForWidth > 0 && availH > maxAvailHForWidth) {
        availH = Math.max(90, maxAvailHForWidth);
    }

    const layout = computeCoverFlowLayout(safeW, safeH, {
        availH,
        fullscreen,
        portrait: false,
        normalizePerspective: true,
    });
    defaultYOffsetWorld = _computeDefaultTopShiftWorld(layout, topClearancePx);
    return layout;
}

function _applyCamera(layout) {
    if (!camera || !layout) return;
    const cam = getThreeCameraParams(layout);
    camera.fov = cam.fov;
    camera.aspect = cam.aspect;
    camera.near = cam.near;
    camera.far = cam.far;
    camera.position.set(cam.position[0], cam.position[1], cam.position[2]);
    camera.up.set(cam.up[0], cam.up[1], cam.up[2]);
    camera.lookAt(cam.lookAt[0], cam.lookAt[1], cam.lookAt[2]);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
}

function _handleResize(container) {
    if (!camera || !webglRenderer || !engine) {
        return;
    }
    const width = container.clientWidth || 1;
    const height = container.clientHeight || 1;
    webglRenderer.setSize(width, height);

    currentLayout = _computeLayoutForViewport(width, height);
    yOffsetDeltaWorld = defaultYOffsetWorld;
    _applyCamera(currentLayout);

    engine.setLayout(currentLayout, { immediate: !engine.animating });
    if (albumTextures.length && engine.selectedIndex >= 0) {
        _syncSlidesFromEngine({ pruneAllOutside: !engine.animating });
    }
    _renderScene();
    _updateCoverBounds();
}

function _measureCenterCoverBounds() {
    if (!camera || !webglRenderer || !engine || engine.selectedIndex < 0 || !currentLayout) {
        return null;
    }
    const slide = slideCards.get(engine.selectedIndex);
    if (!slide?.topPlane || !slide.visible) {
        return null;
    }
    const centerState = engine.covers.get(engine.selectedIndex);
    if (
        centerState &&
        (Math.abs(slide.rotation.y) > COVER_WIDTH_SYNC_ROT_EPS ||
            Math.abs(slide.position.x - currentLayout.cameraEyeX) > COVER_WIDTH_SYNC_X_EPS)
    ) {
        return "unstable";
    }

    slide.updateMatrixWorld(true);
    const rect = webglRenderer.domElement.getBoundingClientRect();
    const viewW = rect.width || currentLayout.viewW;
    const viewH = rect.height || currentLayout.viewH;
    const corners = [
        [-0.5, -0.5],
        [+0.5, -0.5],
        [+0.5, +0.5],
        [-0.5, +0.5],
    ];

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < 4; i += 1) {
        const pt = coverMetricsCorners[i];
        pt.set(corners[i][0], corners[i][1], 0);
        pt.applyMatrix4(slide.topPlane.matrixWorld);
        pt.project(camera);

        const vx = (pt.x * 0.5 + 0.5) * viewW;
        const vy = (-pt.y * 0.5 + 0.5) * viewH;
        minX = Math.min(minX, vx);
        maxX = Math.max(maxX, vx);
        minY = Math.min(minY, vy);
        maxY = Math.max(maxY, vy);
    }

    return {
        left: minX,
        right: maxX,
        top: minY,
        bottom: maxY,
        width: maxX - minX,
        height: maxY - minY,
        centerX: (minX + maxX) / 2,
        centerY: (minY + maxY) / 2,
    };
}

function _updateCoverBounds() {
    const measured = _measureCenterCoverBounds();
    if (measured === null) {
        coverBounds = null;
        return;
    }
    if (measured === "unstable") {
        return;
    }
    coverBounds = measured;
}

function _createFallbackTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, "#1c1e2e");
    grad.addColorStop(1, "#0d0e18");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = "rgba(180, 190, 230, 0.25)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 54, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "rgba(180, 190, 230, 0.35)";
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 16, 0, Math.PI * 2);
    ctx.fill();

    const tex = new THREE.CanvasTexture(canvas);
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.encoding = THREE.sRGBEncoding;
    return tex;
}

function _srgbBrightnessToLinear(value) {
    const s = _clamp(value, 0.0, 1.0);
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function _createReflectionGeometry() {
    const geom = new THREE.PlaneGeometry(1, 1);
    const pos = geom.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const seamLinear = _srgbBrightnessToLinear(COVERFLOW_CONSTANTS.REFLECTION_SEAM_OPACITY);
    const farLinear = _srgbBrightnessToLinear(COVERFLOW_CONSTANTS.REFLECTION_FAR_OPACITY);

    for (let i = 0; i < pos.count; i += 1) {
        const y = pos.getY(i);
        const shade = y < 0 ? seamLinear : farLinear;
        colors[i * 3 + 0] = shade;
        colors[i * 3 + 1] = shade;
        colors[i * 3 + 2] = shade;
    }
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    return geom;
}

function _clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

class SlideCard extends THREE.Object3D {
    constructor(index, texture) {
        super();
        this.index = index;

        // Unlit textured quads matching iTunes D3DRS_LIGHTING=FALSE, D3DRS_CULLMODE=NONE,
        // with per-cover D3DRS_ZFUNC switched dynamically (LESS in center zone, ALWAYS on side stacks)
        this.topMaterial = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 1.0,
            depthTest: true,
            depthWrite: true,
            depthFunc: THREE.AlwaysDepth,
            side: THREE.DoubleSide,
        });

        this.reflectionMaterial = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            vertexColors: true,
            transparent: true,
            opacity: 1.0,
            depthTest: true,
            depthWrite: true,
            depthFunc: THREE.AlwaysDepth,
            side: THREE.DoubleSide,
        });

        this.topPlane = new THREE.Mesh(sharedQuadGeometry, this.topMaterial);
        this.topPlane.frustumCulled = false;
        this.add(this.topPlane);

        this.reflectionPlane = new THREE.Mesh(sharedReflectionGeometry, this.reflectionMaterial);
        this.reflectionPlane.frustumCulled = false;
        this.reflectionPlane.rotation.x = Math.PI;
        this.add(this.reflectionPlane);

        this.applyTexture(texture || defaultTexture);
    }

    applyTexture(texture) {
        const nextTexture = texture || defaultTexture;
        this.topMaterial.map = nextTexture;
        this.reflectionMaterial.map = nextTexture;
        this.topMaterial.needsUpdate = true;
        this.reflectionMaterial.needsUpdate = true;
    }

    updateLayoutAndAppearance(planeW, planeH, alpha, drawIdx, depthTestMode = "ALWAYS") {
        this.topPlane.scale.set(planeW, planeH, 1);
        this.topPlane.position.set(0, 0, 0);

        // Exact 0 px gap mirrored below the cover bottom edge
        this.reflectionPlane.scale.set(planeW, planeH, 1);
        this.reflectionPlane.position.set(0, -planeH, 0);

        // Exact iTunes 10.7 interleaved per-cover draw order (cover then coplanar reflection,
        // matching live D3D9 Frame 329 calls 192501..193310) paired with hardware D3DRS_ZFUNC:
        //   - Side stacks: AlwaysDepth (outside-in painter's order + Z-buffer fill)
        //   - Center transition zone (x_l1 < x < x_r1): LessDepth (true 3D hardware occlusion)
        this.topPlane.renderOrder = drawIdx * 2;
        this.reflectionPlane.renderOrder = drawIdx * 2 + 1;

        const clampedAlpha = _clamp(alpha, 0.0, 1.0);
        const EDGE_FADE_START = 0.30;
        let srgbBrightness;
        let edgeFadeOpacity;
        if (clampedAlpha >= EDGE_FADE_START) {
            const t = (clampedAlpha - EDGE_FADE_START) / (1.0 - EDGE_FADE_START);
            srgbBrightness = 0.78 + 0.22 * t;
            edgeFadeOpacity = 1.0;
        } else {
            const t = clampedAlpha / EDGE_FADE_START;
            const smooth = t * t * (3.0 - 2.0 * t);
            srgbBrightness = 0.32 + 0.46 * smooth;
            edgeFadeOpacity = smooth;
        }
        const linearBrightness = _srgbBrightnessToLinear(srgbBrightness);
        const depthFunc = depthTestMode === "LESS" ? THREE.LessDepth : THREE.AlwaysDepth;
        const depthWrite = edgeFadeOpacity >= 0.999;

        this.topMaterial.color.setRGB(linearBrightness, linearBrightness, linearBrightness);
        this.topMaterial.opacity = edgeFadeOpacity;
        this.topMaterial.depthTest = true;
        this.topMaterial.depthWrite = depthWrite;
        this.topMaterial.depthFunc = depthFunc;

        this.reflectionMaterial.color.setRGB(linearBrightness, linearBrightness, linearBrightness);
        this.reflectionMaterial.opacity = edgeFadeOpacity;
        this.reflectionMaterial.depthTest = true;
        this.reflectionMaterial.depthWrite = depthWrite;
        this.reflectionMaterial.depthFunc = depthFunc;
    }

    dispose() {
        this.topMaterial.dispose();
        this.reflectionMaterial.dispose();
    }
}
