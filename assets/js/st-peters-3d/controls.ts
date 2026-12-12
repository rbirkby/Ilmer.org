import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DIM, getSurfaceY, groundOutlineRadius, type TourWaypoint } from './dimensions.ts';

export type CameraPreset = {
  label: string;
  group: string;
  pos: [number, number, number];
  target: [number, number, number];
  cutaway: boolean;
  doorsOpen: boolean;
};

export const CAMERA_PRESETS: Record<string, CameraPreset> = {
  'exterior-nw': {
    label: 'Exterior NW',
    group: 'Exterior',
    // West-north-west, so the trees just inside the north railings stay out of the shot
    pos: [-27.0, 6.5, -12.0],
    target: [-1.0, 8.0, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'exterior-north': {
    label: 'North Elevation',
    group: 'Exterior',
    // A little west and lower than square-on, looking between the trees inside the north railings
    pos: [-1.5, 3.4, -24.5],
    target: [-0.4, 6.0, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'exterior-south': {
    label: 'South Elevation',
    group: 'Exterior',
    pos: [-4.5, 2.1, 25.5],
    target: [0.4, 7.6, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'exterior-east': {
    label: 'East Gable',
    group: 'Exterior',
    // From the south-east of the path, so the tree between the East gate & the gable stays out of the shot
    pos: [21.5, 5.0, 10.0],
    target: [3.6, 6.5, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'north-porch': {
    label: 'North Porch',
    group: 'Exterior',
    pos: [-1.85, 1.85, -9.2],
    target: [-1.85, 1.65, -3.2],
    cutaway: false,
    doorsOpen: true
  },
  'nave-east': {
    label: 'Nave → Chancel',
    group: 'Interior',
    pos: [-2.75, 1.72, 0.0],
    target: [6.8, 1.92, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'chancel-altar': {
    label: 'Chancel & Altar',
    group: 'Interior',
    pos: [4.25, 1.72, 0.0],
    target: [8.85, 1.72, 0.0],
    cutaway: false,
    doorsOpen: false
  },
  'nave-west': {
    label: 'Nave → Tower',
    group: 'Interior',
    pos: [1.85, 1.72, 0.0],
    target: [-6.6, 1.85, 0.0],
    cutaway: false,
    doorsOpen: true
  },
  'west-belfry': {
    label: 'Belfry & Vestry',
    group: 'Interior',
    pos: [-3.95, 1.68, -0.55],
    target: [-6.75, 2.35, 0.1],
    cutaway: false,
    doorsOpen: false
  },
  bells: {
    label: 'The Bells',
    group: 'Interior',
    pos: [-6.45, 7.6, 1.2],
    target: [-4.9, 5.5, -0.5],
    cutaway: false,
    doorsOpen: false
  },
  'south-wall': {
    label: 'Sower & Plaques',
    group: 'Interior',
    pos: [-0.25, 1.75, -1.55],
    target: [-0.15, 1.88, 2.6],
    cutaway: false,
    doorsOpen: false
  },
  'north-wall': {
    label: 'Jaques Window',
    group: 'Interior',
    pos: [0.5, 1.78, 1.45],
    target: [0.5, 1.92, -2.6],
    cutaway: false,
    doorsOpen: false
  },
  'cutaway-plan': {
    label: 'Floorplan Cutaway',
    group: 'Plan',
    pos: [0.8, 26.5, 9.5],
    target: [0.2, 0.5, 3.2],
    cutaway: true,
    doorsOpen: true
  }
};

// Walk pace in metres per second (Shift boost matches the ~2.3× ratio used by 1839 fly mode)
export const WALK_SPEED = 2.8;
export const WALK_SPEED_SPRINT = 6.4;

export function walkMoveSpeed(shiftHeld: boolean) {
  return shiftHeld ? WALK_SPEED_SPRINT : WALK_SPEED;
}

export function createCameraController(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
  const orbit = new OrbitControls(camera, domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.07;
  orbit.maxPolarAngle = Math.PI * 0.72;
  orbit.minDistance = 0.42;
  orbit.maxDistance = 42;
  orbit.target.set(...CAMERA_PRESETS['exterior-south'].target);

  let mode = 'orbit'; // 'orbit' | 'walk'
  let transition: {
    startPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endPos: THREE.Vector3;
    endTarget: THREE.Vector3;
    t: number;
    duration: number;
  } | null = null;
  let tour: {
    waypoints: TourWaypoint[];
    posNodes: THREE.Vector3[];
    targetNodes: THREE.Vector3[];
    idx: number;
    t: number;
    onStep?: (waypoint: TourWaypoint, index: number, count: number) => void;
    onEnd?: (completed: boolean) => void;
  } | null = null;

  const keys = new Set<string>();
  let shiftHeld = false;
  let yaw = 0;
  let pitch = 0;
  let draggingLook = false;
  let lookPointerId: number | null = null;
  // Analog walk input from the on-screen joystick (x: right, y: forward, each -1..1)
  const stick = { x: 0, y: 0 };
  let lastMouseX = 0;
  let lastMouseY = 0;

  function clearMovementKeys() {
    keys.clear();
    shiftHeld = false;
  }

  function syncWalkAnglesFromCamera() {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    yaw = Math.atan2(-dir.x, -dir.z);
    pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -0.85, 0.85));
  }

  function stopTour(completed = false) {
    if (!tour) return;
    const cb = tour.onEnd;
    tour = null;
    if (cb) cb(completed);
  }

  // Evaluate a smooth C1 cubic Catmull-Rom segment between p1 and p2 with neighbor control points p0 and p3
  function evalCatmullRomVec3(
    out: THREE.Vector3,
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    p3: THREE.Vector3,
    t: number,
    tension = 0.42
  ) {
    const t2 = t * t;
    const t3 = t2 * t;
    const s = (1 - tension) * 0.5;

    const m1x = (p2.x - p0.x) * s;
    const m1y = (p2.y - p0.y) * s;
    const m1z = (p2.z - p0.z) * s;
    const m2x = (p3.x - p1.x) * s;
    const m2y = (p3.y - p1.y) * s;
    const m2z = (p3.z - p1.z) * s;

    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    out.set(
      h00 * p1.x + h10 * m1x + h01 * p2.x + h11 * m2x,
      h00 * p1.y + h10 * m1y + h01 * p2.y + h11 * m2y,
      h00 * p1.z + h10 * m1z + h01 * p2.z + h11 * m2z
    );
  }

  function startTour(
    waypoints: TourWaypoint[],
    {
      onStep,
      onEnd
    }: {
      onStep?: (waypoint: TourWaypoint, index: number, count: number) => void;
      onEnd?: (completed: boolean) => void;
    } = {}
  ) {
    if (!waypoints || waypoints.length === 0) return;
    stopTour(false);
    if (mode === 'walk') {
      setMode('orbit');
    }
    transition = null;
    orbit.maxPolarAngle = Math.PI * 0.85;

    // Build control point arrays starting at the current camera position/target so the flight spline is C1-continuous
    const posNodes = [camera.position.clone(), ...waypoints.map((w) => new THREE.Vector3(...w.pos))];
    const targetNodes = [orbit.target.clone(), ...waypoints.map((w) => new THREE.Vector3(...w.target))];

    // If the camera is already very close to waypoint 0, skip straight to segment 1 so there is no initial pause
    const startIdx = posNodes[0].distanceTo(posNodes[1]) < 0.35 && waypoints.length > 1 ? 1 : 0;

    tour = {
      waypoints,
      posNodes,
      targetNodes,
      idx: startIdx,
      t: 0,
      onStep,
      onEnd
    };
    if (onStep) onStep(waypoints[startIdx], startIdx, waypoints.length);
  }

  function setMode(newMode: string) {
    if (newMode === mode) return;
    stopTour(false);
    mode = newMode;
    transition = null;
    if (mode === 'walk') {
      orbit.enabled = false;
      syncWalkAnglesFromCamera();
      if (camera.position.y > 3.2) {
        camera.position.set(DIM.porch.xCenter, 1.68, -6.5);
        yaw = Math.PI;
        pitch = 0;
      }
    } else {
      orbit.enabled = true;
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      orbit.target.copy(camera.position).addScaledVector(forward, 4.0);
    }
  }

  function focusOn(
    endPos: THREE.Vector3,
    endTarget: THREE.Vector3,
    { duration = 0.85, maxPolarAngle = Math.PI * 0.72 }: { duration?: number; maxPolarAngle?: number } = {}
  ) {
    stopTour(false);
    if (mode === 'walk') {
      setMode('orbit');
    }
    transition = {
      startPos: camera.position.clone(),
      startTarget: orbit.target.clone(),
      endPos: endPos.clone(),
      endTarget: endTarget.clone(),
      t: 0,
      duration
    };
    orbit.maxPolarAngle = maxPolarAngle;
  }

  function goToPreset(presetKey: string, onPresetMeta?: (preset: CameraPreset) => void) {
    const p = CAMERA_PRESETS[presetKey];
    if (!p) return;
    stopTour(false);
    if (mode === 'walk') {
      setMode('orbit');
    }
    if (onPresetMeta) onPresetMeta(p);
    focusOn(new THREE.Vector3(...p.pos), new THREE.Vector3(...p.target), {
      maxPolarAngle: p.group === 'Interior' ? Math.PI * 0.85 : Math.PI * 0.72
    });
  }

  const MIN_CAMERA_CLEARANCE = 0.35;
  const MIN_TARGET_CLEARANCE = 0.05;
  const clampOffset = new THREE.Vector3();

  function clampCameraAboveGround() {
    const minTargetY = getSurfaceY(orbit.target.x, orbit.target.z) + MIN_TARGET_CLEARANCE;
    if (orbit.target.y < minTargetY) {
      orbit.target.y = minTargetY;
    }

    const minCamY = getSurfaceY(camera.position.x, camera.position.z) + MIN_CAMERA_CLEARANCE;
    if (camera.position.y < minCamY) {
      if (mode === 'orbit') {
        clampOffset.subVectors(camera.position, orbit.target);
        const radius = clampOffset.length();
        const clampedDy = minCamY - orbit.target.y;
        if (Math.abs(clampedDy) < radius) {
          const horizTarget = Math.sqrt(radius * radius - clampedDy * clampedDy);
          const horizCur = Math.hypot(clampOffset.x, clampOffset.z);
          if (horizCur > 1e-4) {
            const scale = horizTarget / horizCur;
            clampOffset.x *= scale;
            clampOffset.z *= scale;
          }
          clampOffset.y = clampedDy;
          camera.position.copy(orbit.target).add(clampOffset);
        } else {
          camera.position.y = minCamY;
        }
        const adjustedMinY = getSurfaceY(camera.position.x, camera.position.z) + MIN_CAMERA_CLEARANCE;
        if (camera.position.y < adjustedMinY) {
          camera.position.y = adjustedMinY;
        }
        camera.lookAt(orbit.target);
      } else {
        camera.position.y = minCamY;
      }
    }
  }

  orbit.addEventListener('change', clampCameraAboveGround);

  function isEditableTarget(target: EventTarget | null) {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  window.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target)) return;
    if (mode === 'walk' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    keys.add(e.code);
    // Match 1839 fly mode: treat Shift via key name, and pick up a held Shift even if its own
    // keydown was missed (e.g. pressed before the page had focus)
    if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.shiftKey) {
      shiftHeld = true;
    }
  });
  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
    if (e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      shiftHeld = false;
      keys.delete('ShiftLeft');
      keys.delete('ShiftRight');
    }
  });
  window.addEventListener('blur', clearMovementKeys);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearMovementKeys();
  });

  domElement.addEventListener('pointerdown', (e) => {
    // Only one pointer steers the view, so a thumb on the joystick doesn't also turn the head
    if (mode === 'walk' && e.button === 0 && !draggingLook) {
      draggingLook = true;
      lookPointerId = e.pointerId;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
    }
    if (transition) transition = null;
    if (tour) stopTour(false);
  });
  domElement.addEventListener(
    'wheel',
    () => {
      if (tour) stopTour(false);
    },
    { passive: true }
  );
  window.addEventListener('pointermove', (e) => {
    if (!draggingLook || mode !== 'walk' || e.pointerId !== lookPointerId) return;
    const dx = e.clientX - lastMouseX;
    const dy = e.clientY - lastMouseY;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    yaw -= dx * 0.0038;
    pitch = THREE.MathUtils.clamp(pitch - dy * 0.0034, -1.25, 1.25);
  });
  const endLook = (e: PointerEvent) => {
    if (e.pointerId !== lookPointerId) return;
    draggingLook = false;
    lookPointerId = null;
  };
  window.addEventListener('pointerup', endLook);
  window.addEventListener('pointercancel', endLook);

  // Hoisted scratch objects for per-frame camera updates (avoids per-frame allocations)
  const walkEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const scratchFwd = new THREE.Vector3();
  const scratchRight = new THREE.Vector3();
  const scratchDelta = new THREE.Vector3();
  const WORLD_UP = new THREE.Vector3(0, 1, 0);

  function update(dt: number) {
    if (tour) {
      const n = tour.waypoints.length;
      const wp = tour.waypoints[tour.idx];
      // Combine move duration + a fraction of hold time into a single continuous glide segment (no dead stops!)
      const segDur = Math.max(0.5, (wp.duration ?? 2.4) + (wp.hold ?? 0) * 0.55);
      tour.t += dt / segDur;

      while (tour.t >= 1 && tour.idx < n - 1) {
        tour.t -= 1;
        tour.idx += 1;
        const nextWp = tour.waypoints[tour.idx];
        if (tour.onStep) tour.onStep(nextWp, tour.idx, n);
      }

      if (tour.idx >= n - 1 && tour.t >= 1) {
        camera.position.copy(tour.posNodes[n]);
        orbit.target.copy(tour.targetNodes[n]);
        orbit.maxPolarAngle = Math.PI * 0.72;
        stopTour(true);
        orbit.update();
        clampCameraAboveGround();
        return;
      }

      // Smooth continuous parameter u: ease in gently only at tour start, ease out gently only at tour end,
      // and keep continuous non-zero velocity through all intermediate waypoints
      const rawT = THREE.MathUtils.clamp(tour.t, 0, 1);
      let u = rawT;
      if (tour.idx === 0) {
        u = rawT * rawT * (2 - rawT); // Smooth start from rest
      } else if (tour.idx === n - 1) {
        u = 1 - (1 - rawT) * (1 - rawT); // Smooth landing at end
      }

      // Node index k in posNodes/targetNodes: segment `tour.idx` interpolates from node `k` to `k + 1`
      const k = tour.idx;
      const maxK = n;
      const p0 = tour.posNodes[Math.max(0, k - 1)];
      const p1 = tour.posNodes[k];
      const p2 = tour.posNodes[Math.min(maxK, k + 1)];
      const p3 = tour.posNodes[Math.min(maxK, k + 2)];

      const t0 = tour.targetNodes[Math.max(0, k - 1)];
      const t1 = tour.targetNodes[k];
      const t2 = tour.targetNodes[Math.min(maxK, k + 1)];
      const t3 = tour.targetNodes[Math.min(maxK, k + 2)];

      // Tighter tension along the North Porch doorway corridor so the camera tracks straight through the arch
      const isDoorCorridor = Math.abs(p1.x - DIM.porch.xCenter) < 0.05 && Math.abs(p2.x - DIM.porch.xCenter) < 0.05;
      evalCatmullRomVec3(camera.position, p0, p1, p2, p3, u, isDoorCorridor ? 0.78 : 0.45);
      evalCatmullRomVec3(orbit.target, t0, t1, t2, t3, u, 0.42);

      orbit.update();
      clampCameraAboveGround();
      return;
    }

    if (transition) {
      transition.t = Math.min(1, transition.t + dt / transition.duration);
      const s =
        transition.t < 0.5
          ? 4 * transition.t * transition.t * transition.t
          : 1 - Math.pow(-2 * transition.t + 2, 3) / 2;
      camera.position.lerpVectors(transition.startPos, transition.endPos, s);
      orbit.target.lerpVectors(transition.startTarget, transition.endTarget, s);
      if (transition.t >= 1) transition = null;
      orbit.update();
      clampCameraAboveGround();
      return;
    }

    if (mode === 'walk') {
      walkEuler.set(pitch, yaw, 0, 'YXZ');
      camera.quaternion.setFromEuler(walkEuler);

      const sprinting = shiftHeld || keys.has('ShiftLeft') || keys.has('ShiftRight');
      const moveSpeed = walkMoveSpeed(sprinting) * dt;
      scratchFwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      scratchRight.set(Math.cos(yaw), 0, -Math.sin(yaw));

      if (keys.has('KeyW') || keys.has('ArrowUp')) camera.position.addScaledVector(scratchFwd, moveSpeed);
      if (keys.has('KeyS') || keys.has('ArrowDown')) camera.position.addScaledVector(scratchFwd, -moveSpeed);
      if (keys.has('KeyD') || keys.has('ArrowRight')) camera.position.addScaledVector(scratchRight, moveSpeed);
      if (keys.has('KeyA') || keys.has('ArrowLeft')) camera.position.addScaledVector(scratchRight, -moveSpeed);
      // Joystick: walking pace for most of its travel, quickening towards a stride near the rim
      const push = Math.hypot(stick.x, stick.y);
      if (push > 0.08) {
        const pace = (push > 0.9 ? WALK_SPEED_SPRINT * 0.66 : WALK_SPEED) * dt;
        camera.position.addScaledVector(scratchFwd, stick.y * pace);
        camera.position.addScaledVector(scratchRight, stick.x * pace);
      }

      // Free to wander the fields round the churchyard, stopping a few metres short of the land's edge
      const walkR = Math.hypot(camera.position.x, camera.position.z);
      const maxR = groundOutlineRadius(Math.atan2(camera.position.z, camera.position.x)) - 4;
      if (walkR > maxR) {
        camera.position.x *= maxR / walkR;
        camera.position.z *= maxR / walkR;
      }

      const targetY = getSurfaceY(camera.position.x, camera.position.z) + 1.62;
      camera.position.y = THREE.MathUtils.lerp(camera.position.y, targetY, Math.min(1, dt * 10));
      clampCameraAboveGround();
    } else {
      const moveSpeed = 5.5 * dt;
      if (keys.has('KeyW') || keys.has('KeyS') || keys.has('KeyA') || keys.has('KeyD')) {
        camera.getWorldDirection(scratchFwd);
        scratchFwd.y = 0;
        scratchFwd.normalize();
        scratchRight.crossVectors(scratchFwd, WORLD_UP).normalize();
        scratchDelta.set(0, 0, 0);
        if (keys.has('KeyW')) scratchDelta.addScaledVector(scratchFwd, moveSpeed);
        if (keys.has('KeyS')) scratchDelta.addScaledVector(scratchFwd, -moveSpeed);
        if (keys.has('KeyD')) scratchDelta.addScaledVector(scratchRight, moveSpeed);
        if (keys.has('KeyA')) scratchDelta.addScaledVector(scratchRight, -moveSpeed);
        camera.position.add(scratchDelta);
        orbit.target.add(scratchDelta);
      }
      orbit.update();
      clampCameraAboveGround();
    }
  }

  return {
    orbit,
    getMode: () => mode,
    setMode,
    goToPreset,
    focusOn,
    startTour,
    stopTour,
    isTouring: () => Boolean(tour),
    // A tour or a glide to a viewpoint is moving the camera
    isBusy: () => Boolean(tour || transition),
    setMoveInput(x: number, y: number) {
      stick.x = x;
      stick.y = y;
    },
    update
  };
}
