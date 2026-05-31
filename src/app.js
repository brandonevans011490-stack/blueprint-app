(function () {
  const h = React.createElement;
  const { useEffect, useMemo, useRef, useState } = React;

  const DISCLAIMER = "Measurements are approximate and must be field verified.";
  const DB_NAME = "concrete-blueprint-ai";
  const DB_STORE = "projects";
  const LOCAL_FALLBACK_KEY = "concrete-blueprint-ai-projects";
  const MAX_IMAGE_DIM = 2200;

  function todayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  function makeId() {
    return `project-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function defaultProject() {
    return {
      id: makeId(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      customer: "",
      address: "",
      date: todayISO(),
      company: "",
      logoDataUrl: "",
      imageDataUrl: "",
      imageName: "",
      imageWidth: 0,
      imageHeight: 0,
      knownFeet: 16,
      scaleLine: [],
      polygon: [],
      thicknessInches: 4,
      includeMesh: true,
      includeRebar: false,
      rebarSpacingInches: 24,
      useAiSegmentation: false,
      detection: null,
      notes: ""
    };
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(DB_STORE)) {
          const store = db.createObjectStore(DB_STORE, { keyPath: "id" });
          store.createIndex("updatedAt", "updatedAt");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function idbAction(mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const store = tx.objectStore(DB_STORE);
      const result = action(store);
      tx.oncomplete = () => resolve(result && "result" in result ? result.result : result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    }).finally(() => db.close());
  }

  async function loadProjects() {
    try {
      const projects = await idbAction("readonly", (store) => store.getAll());
      return projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    } catch (error) {
      const raw = localStorage.getItem(LOCAL_FALLBACK_KEY);
      return raw ? JSON.parse(raw) : [];
    }
  }

  async function saveProject(project) {
    const saved = { ...project, updatedAt: new Date().toISOString() };
    try {
      await idbAction("readwrite", (store) => store.put(saved));
    } catch (error) {
      const current = await loadProjects();
      const next = [saved, ...current.filter((item) => item.id !== saved.id)].slice(0, 30);
      localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(next));
    }
    return saved;
  }

  async function deleteProject(id) {
    try {
      await idbAction("readwrite", (store) => store.delete(id));
    } catch (error) {
      const current = await loadProjects();
      localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(current.filter((item) => item.id !== id)));
    }
  }

  function distance(a, b) {
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function polygonArea(points) {
    if (!points || points.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  function polygonPerimeter(points) {
    if (!points || points.length < 2) return 0;
    let total = 0;
    for (let i = 0; i < points.length; i += 1) {
      total += distance(points[i], points[(i + 1) % points.length]);
    }
    return total;
  }

  function bbox(points) {
    if (!points || !points.length) return null;
    return points.reduce(
      (box, point) => ({
        minX: Math.min(box.minX, point.x),
        minY: Math.min(box.minY, point.y),
        maxX: Math.max(box.maxX, point.x),
        maxY: Math.max(box.maxY, point.y)
      }),
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
    );
  }

  function centroid(points) {
    if (!points || !points.length) return { x: 0, y: 0 };
    const total = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 });
    return { x: total.x / points.length, y: total.y / points.length };
  }

  function pointLineDistance(point, a, b) {
    const lengthSq = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    if (!lengthSq) return distance(point, a);
    const t = clamp(((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / lengthSq, 0, 1);
    return distance(point, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
  }

  function perpendicularDistance(point, lineStart, lineEnd) {
    const numerator = Math.abs(
      (lineEnd.y - lineStart.y) * point.x -
        (lineEnd.x - lineStart.x) * point.y +
        lineEnd.x * lineStart.y -
        lineEnd.y * lineStart.x
    );
    const denominator = distance(lineStart, lineEnd) || 1;
    return numerator / denominator;
  }

  function rdp(points, epsilon) {
    if (points.length < 3) return points.slice();
    let maxDistance = 0;
    let index = 0;
    for (let i = 1; i < points.length - 1; i += 1) {
      const currentDistance = perpendicularDistance(points[i], points[0], points[points.length - 1]);
      if (currentDistance > maxDistance) {
        index = i;
        maxDistance = currentDistance;
      }
    }
    if (maxDistance > epsilon) {
      const left = rdp(points.slice(0, index + 1), epsilon);
      const right = rdp(points.slice(index), epsilon);
      return left.slice(0, -1).concat(right);
    }
    return [points[0], points[points.length - 1]];
  }

  function simplifyClosedPolygon(points, epsilon) {
    if (!points || points.length < 4) return points ? points.slice() : [];
    const closed = points.concat([points[0]]);
    const simplified = rdp(closed, epsilon).slice(0, -1);
    return simplified.length >= 3 ? simplified : points.slice();
  }

  function calculateMetrics(project) {
    if (!project.scaleLine || project.scaleLine.length !== 2 || !Number(project.knownFeet) || project.polygon.length < 3) {
      return null;
    }
    const pxPerFt = distance(project.scaleLine[0], project.scaleLine[1]) / Number(project.knownFeet);
    if (!pxPerFt || !Number.isFinite(pxPerFt)) return null;

    const areaSqFt = polygonArea(project.polygon) / (pxPerFt ** 2);
    const perimeterFt = polygonPerimeter(project.polygon) / pxPerFt;
    const thicknessFeet = Number(project.thicknessInches || 0) / 12;
    const yards = (areaSqFt * thicknessFeet) / 27;
    const box = bbox(project.polygon);
    const widthFt = box ? (box.maxX - box.minX) / pxPerFt : 0;
    const depthFt = box ? (box.maxY - box.minY) / pxPerFt : 0;
    const meshSheets = Math.ceil((areaSqFt * 1.1) / 50);
    const spacingFt = Number(project.rebarSpacingInches || 24) / 12;
    const rebarRunsA = spacingFt ? Math.ceil(widthFt / spacingFt) + 1 : 0;
    const rebarRunsB = spacingFt ? Math.ceil(depthFt / spacingFt) + 1 : 0;
    const rebarFeet = project.includeRebar ? Math.ceil((rebarRunsA * depthFt + rebarRunsB * widthFt) * 1.1) : 0;
    const rebarPieces20 = rebarFeet ? Math.ceil(rebarFeet / 20) : 0;

    return {
      pxPerFt,
      areaSqFt,
      perimeterFt,
      yards,
      widthFt,
      depthFt,
      meshSheets,
      rebarFeet,
      rebarPieces20
    };
  }

  function formatNumber(value, digits) {
    if (!Number.isFinite(value)) return "0";
    return value.toLocaleString(undefined, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function formatFeet(value) {
    return `${formatNumber(value, value >= 10 ? 1 : 2)} ft`;
  }

  function escapeXml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sanitizeFileName(value) {
    const clean = String(value || "concrete-blueprint")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return clean || "concrete-blueprint";
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Could not load image"));
      image.src = dataUrl;
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function normalizeImageFile(file, maxDim) {
    const raw = await readFileAsDataUrl(file);
    const image = await loadImage(raw);
    const scale = Math.min(1, maxDim / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, width, height);
    return {
      dataUrl: canvas.toDataURL("image/jpeg", 0.9),
      width,
      height,
      name: file.name || "photo.jpg"
    };
  }

  function sampleConcretePhoto() {
    const canvas = document.createElement("canvas");
    canvas.width = 1500;
    canvas.height = 1000;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#b8c8d8";
    ctx.fillRect(0, 0, canvas.width, 330);
    ctx.fillStyle = "#d9dde2";
    ctx.fillRect(0, 210, canvas.width, 280);
    ctx.fillStyle = "#a7b0ba";
    for (let x = 105; x < 1400; x += 135) {
      ctx.fillRect(x, 236, 5, 198);
    }
    ctx.fillStyle = "#5f8f57";
    ctx.fillRect(0, 488, canvas.width, 512);
    ctx.fillStyle = "#aeb5b9";
    ctx.beginPath();
    ctx.moveTo(565, 410);
    ctx.lineTo(930, 410);
    ctx.lineTo(1265, 940);
    ctx.lineTo(250, 940);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#8d969a";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(565, 410);
    ctx.lineTo(930, 410);
    ctx.lineTo(1265, 940);
    ctx.lineTo(250, 940);
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.35)";
    ctx.lineWidth = 5;
    for (let i = 0; i < 5; i += 1) {
      const t = i / 4;
      const leftX = 565 + (250 - 565) * t;
      const rightX = 930 + (1265 - 930) * t;
      const y = 410 + (940 - 410) * t;
      ctx.beginPath();
      ctx.moveTo(leftX, y);
      ctx.lineTo(rightX, y);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(0,0,0,.08)";
    ctx.fillRect(572, 236, 348, 184);
    ctx.fillStyle = "#f5f6f8";
    ctx.fillRect(590, 248, 312, 152);
    ctx.fillStyle = "#88939d";
    ctx.font = "bold 42px Arial";
    ctx.fillText("16 ft", 700, 344);
    return {
      dataUrl: canvas.toDataURL("image/jpeg", 0.92),
      width: canvas.width,
      height: canvas.height,
      name: "sample-driveway.jpg",
      scaleLine: [
        { x: 590, y: 400 },
        { x: 902, y: 400 }
      ],
      knownFeet: 16
    };
  }

  function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const saturation = max === 0 ? 0 : delta / max;
    return { value: max, saturation };
  }

  function averageColor(data, width, height, point, radius) {
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    const minX = Math.max(0, Math.round(point.x - radius));
    const maxX = Math.min(width - 1, Math.round(point.x + radius));
    const minY = Math.max(0, Math.round(point.y - radius));
    const maxY = Math.min(height - 1, Math.round(point.y + radius));
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const offset = (y * width + x) * 4;
        r += data[offset];
        g += data[offset + 1];
        b += data[offset + 2];
        count += 1;
      }
    }
    return count ? { r: r / count, g: g / count, b: b / count } : { r: 128, g: 128, b: 128 };
  }

  function colorDistance(pixel, seed) {
    return Math.hypot(pixel.r - seed.r, pixel.g - seed.g, pixel.b - seed.b);
  }

  function buildConcreteMask(data, width, height, project, ratio) {
    const seedPoints = [
      { x: width * 0.5, y: height * 0.62 },
      { x: width * 0.5, y: height * 0.78 },
      { x: width * 0.36, y: height * 0.66 },
      { x: width * 0.64, y: height * 0.66 }
    ];

    if (project.scaleLine && project.scaleLine.length === 2) {
      seedPoints.push({
        x: ((project.scaleLine[0].x + project.scaleLine[1].x) / 2) * ratio,
        y: ((project.scaleLine[0].y + project.scaleLine[1].y) / 2) * ratio
      });
    }

    const seeds = seedPoints.map((point) => averageColor(data, width, height, point, 11));
    const mask = new Uint8Array(width * height);

    for (let i = 0; i < width * height; i += 1) {
      const offset = i * 4;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      const hsv = rgbToHsv(r, g, b);
      const neutral = hsv.saturation < 0.34 && hsv.value > 42 && hsv.value < 245;
      const notGrass = !(g > r + 20 && g > b + 18 && hsv.saturation > 0.14);
      const notSky = !(b > r + 24 && b > g + 10 && hsv.value > 120);
      const closeToSeed = seeds.some((seed) => colorDistance({ r, g, b }, seed) < 54);
      const warmOrCoolConcrete = Math.abs(r - g) < 58 && Math.abs(g - b) < 66;

      if ((neutral || closeToSeed) && warmOrCoolConcrete && notGrass && notSky) {
        mask[i] = 1;
      }
    }

    return mask;
  }

  function dilate(mask, width, height, radius) {
    const out = new Uint8Array(mask.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let hit = 0;
        for (let dy = -radius; dy <= radius && !hit; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height && mask[ny * width + nx]) {
              hit = 1;
              break;
            }
          }
        }
        out[y * width + x] = hit;
      }
    }
    return out;
  }

  function erode(mask, width, height, radius) {
    const out = new Uint8Array(mask.length);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let keep = 1;
        for (let dy = -radius; dy <= radius && keep; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= height || !mask[ny * width + nx]) {
              keep = 0;
              break;
            }
          }
        }
        out[y * width + x] = keep;
      }
    }
    return out;
  }

  function cleanMask(mask, width, height) {
    let current = dilate(mask, width, height, 2);
    current = erode(current, width, height, 2);
    current = erode(current, width, height, 1);
    current = dilate(current, width, height, 1);
    return current;
  }

  function findBestComponent(mask, width, height, project, ratio) {
    const total = width * height;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let best = null;
    const scaleA = project.scaleLine && project.scaleLine.length === 2 ? { x: project.scaleLine[0].x * ratio, y: project.scaleLine[0].y * ratio } : null;
    const scaleB = project.scaleLine && project.scaleLine.length === 2 ? { x: project.scaleLine[1].x * ratio, y: project.scaleLine[1].y * ratio } : null;

    for (let start = 0; start < total; start += 1) {
      if (!mask[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      const pixels = [];
      queue[tail] = start;
      tail += 1;
      visited[start] = 1;
      let count = 0;
      let minX = width;
      let minY = height;
      let maxX = 0;
      let maxY = 0;
      let centerHits = 0;
      let bottomHits = 0;
      let lineHits = 0;

      while (head < tail) {
        const index = queue[head];
        head += 1;
        pixels.push(index);
        count += 1;
        const x = index % width;
        const y = Math.floor(index / width);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        if (x > width * 0.18 && x < width * 0.82 && y > height * 0.25 && y < height * 0.96) centerHits += 1;
        if (y > height * 0.68) bottomHits += 1;
        if (scaleA && scaleB && pointLineDistance({ x, y }, scaleA, scaleB) < 7) lineHits += 1;

        const neighbors = [index - 1, index + 1, index - width, index + width, index - width - 1, index - width + 1, index + width - 1, index + width + 1];
        for (const next of neighbors) {
          if (next < 0 || next >= total || visited[next] || !mask[next]) continue;
          const nx = next % width;
          const xDiff = Math.abs(nx - x);
          if (xDiff > 1) continue;
          visited[next] = 1;
          queue[tail] = next;
          tail += 1;
        }
      }

      if (count < total * 0.004) continue;
      const areaRatio = count / total;
      const centerRatio = centerHits / count;
      const bottomRatio = bottomHits / count;
      const lineRatio = lineHits / Math.max(1, count);
      let score = count * (1 + centerRatio * 1.2 + bottomRatio * 0.7 + lineRatio * 0.3);
      if (maxY < height * 0.48) score *= 0.45;
      if (areaRatio > 0.88) score *= 0.35;
      if ((maxX - minX) < width * 0.08 || (maxY - minY) < height * 0.08) score *= 0.35;

      if (!best || score > best.score) {
        best = { pixels, count, minX, minY, maxX, maxY, score };
      }
    }

    if (!best) return null;
    const componentMask = new Uint8Array(total);
    best.pixels.forEach((index) => {
      componentMask[index] = 255;
    });
    return { ...best, mask: componentMask };
  }

  function trimTopAttachedBackground(component, width, height, project, ratio) {
    if (!component || component.minY > height * 0.3 || component.maxY < height * 0.55) return null;

    const rowCounts = new Int32Array(height);
    for (const index of component.pixels) {
      rowCounts[Math.floor(index / width)] += 1;
    }

    let sawWideBand = false;
    let cutoff = -1;
    const searchEnd = Math.min(height - 1, Math.round(height * 0.68), component.maxY);
    for (let y = component.minY; y <= searchEnd; y += 1) {
      const rowRatio = rowCounts[y] / width;
      if (rowRatio > 0.66 && y < height * 0.5) {
        sawWideBand = true;
      }
      if (sawWideBand && y > height * 0.2 && rowRatio > 0.03 && rowRatio < 0.56) {
        cutoff = y;
        break;
      }
    }

    if (cutoff < 0 && project.scaleLine && project.scaleLine.length === 2) {
      const scaleY = Math.max(project.scaleLine[0].y, project.scaleLine[1].y) * ratio;
      cutoff = Math.round(clamp(scaleY + height * 0.08, height * 0.24, height * 0.62));
    }

    if (cutoff < 0 || cutoff >= height - 8) return null;

    const trimmed = component.mask.slice();
    for (let y = 0; y < cutoff; y += 1) {
      trimmed.fill(0, y * width, (y + 1) * width);
    }
    return findBestComponent(trimmed, width, height, project, ratio);
  }

  function contourWithOpenCv(component, width, height) {
    const cv = window.cv;
    if (!window.__opencvReady || !cv || !cv.Mat) return null;

    let mat;
    let kernel;
    let contours;
    let hierarchy;
    let bestContour = null;
    let approx;
    try {
      mat = new cv.Mat(height, width, cv.CV_8UC1);
      mat.data.set(component.mask);
      kernel = cv.Mat.ones(5, 5, cv.CV_8U);
      cv.morphologyEx(mat, mat, cv.MORPH_CLOSE, kernel);
      cv.morphologyEx(mat, mat, cv.MORPH_OPEN, kernel);
      contours = new cv.MatVector();
      hierarchy = new cv.Mat();
      cv.findContours(mat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      let bestArea = 0;
      for (let i = 0; i < contours.size(); i += 1) {
        const contour = contours.get(i);
        const area = cv.contourArea(contour);
        if (area > bestArea) {
          if (bestContour) bestContour.delete();
          bestContour = contour;
          bestArea = area;
        } else {
          contour.delete();
        }
      }
      if (!bestContour) return null;
      const perimeter = cv.arcLength(bestContour, true);
      approx = new cv.Mat();
      let epsilon = Math.max(5, perimeter * 0.012);
      cv.approxPolyDP(bestContour, approx, epsilon, true);
      while (approx.rows > 14 && epsilon < perimeter * 0.08) {
        approx.delete();
        approx = new cv.Mat();
        epsilon *= 1.35;
        cv.approxPolyDP(bestContour, approx, epsilon, true);
      }
      const points = [];
      for (let i = 0; i < approx.rows; i += 1) {
        points.push({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] });
      }
      return points.length >= 3 ? points : null;
    } catch (error) {
      return null;
    } finally {
      if (mat) mat.delete();
      if (kernel) kernel.delete();
      if (contours) contours.delete();
      if (hierarchy) hierarchy.delete();
      if (bestContour) bestContour.delete();
      if (approx) approx.delete();
    }
  }

  function boundaryPoints(mask, width, height) {
    const points = [];
    const stride = Math.max(1, Math.round(Math.max(width, height) / 700));
    for (let y = 1; y < height - 1; y += stride) {
      for (let x = 1; x < width - 1; x += stride) {
        const index = y * width + x;
        if (!mask[index]) continue;
        if (!mask[index - 1] || !mask[index + 1] || !mask[index - width] || !mask[index + width]) {
          points.push({ x, y });
        }
      }
    }
    return points;
  }

  function cross(o, a, b) {
    return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  }

  function convexHull(points) {
    if (points.length <= 3) return points.slice();
    const sorted = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    const lower = [];
    for (const point of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
      lower.push(point);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const point = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
      upper.push(point);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }

  function fallbackComponentPolygon(component, width, height) {
    const points = boundaryPoints(component.mask, width, height);
    const hull = convexHull(points);
    return hull.length >= 3 ? simplifyClosedPolygon(hull, 9) : [
      { x: component.minX, y: component.minY },
      { x: component.maxX, y: component.minY },
      { x: component.maxX, y: component.maxY },
      { x: component.minX, y: component.maxY }
    ];
  }

  function fallbackCenterPolygon(width, height) {
    return [
      { x: width * 0.28, y: height * 0.38 },
      { x: width * 0.72, y: height * 0.38 },
      { x: width * 0.86, y: height * 0.9 },
      { x: width * 0.14, y: height * 0.9 }
    ];
  }

  async function detectConcreteArea(project) {
    if (project.useAiSegmentation && typeof window.aiConcreteSegmenter === "function") {
      const ai = await window.aiConcreteSegmenter({
        imageDataUrl: project.imageDataUrl,
        scaleLine: project.scaleLine,
        knownFeet: Number(project.knownFeet || 0)
      });
      if (ai && Array.isArray(ai.polygon) && ai.polygon.length >= 3) {
        return {
          polygon: ai.polygon,
          detection: {
            method: "AI segmentation",
            confidence: ai.confidence || 92,
            areaRatio: 0
          }
        };
      }
    }

    const image = await loadImage(project.imageDataUrl);
    const ratio = Math.min(1, 780 / Math.max(image.width, image.height));
    const width = Math.max(80, Math.round(image.width * ratio));
    const height = Math.max(80, Math.round(image.height * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const mask = cleanMask(buildConcreteMask(imageData.data, width, height, project, ratio), width, height);
    let component = findBestComponent(mask, width, height, project, ratio);

    if (!component) {
      return {
        polygon: fallbackCenterPolygon(image.width, image.height),
        detection: {
          method: "Fallback outline",
          confidence: 45,
          areaRatio: 0
        }
      };
    }

    const trimmed = trimTopAttachedBackground(component, width, height, project, ratio);
    if (trimmed && trimmed.count > width * height * 0.01 && trimmed.count < component.count * 0.98) {
      component = trimmed;
    }

    let points = contourWithOpenCv(component, width, height);
    let method = points ? "OpenCV contour" : "Canvas contour";
    if (!points) {
      points = fallbackComponentPolygon(component, width, height);
    }
    points = points.map((point) => ({
      x: clamp(point.x / ratio, 0, image.width),
      y: clamp(point.y / ratio, 0, image.height)
    }));
    points = simplifyClosedPolygon(points, Math.max(image.width, image.height) * 0.006);
    if (points.length < 3) {
      points = fallbackCenterPolygon(image.width, image.height);
      method = "Fallback outline";
    }

    const areaRatio = component.count / (width * height);
    const confidence = clamp(Math.round(48 + areaRatio * 120 + Math.min(points.length, 8) * 2), 48, 96);
    return {
      polygon: points,
      detection: {
        method,
        confidence,
        areaRatio
      }
    };
  }

  function makeRectangleFromPolygon(project) {
    const box = bbox(project.polygon);
    if (!box) return project.polygon;
    return [
      { x: box.minX, y: box.minY },
      { x: box.maxX, y: box.minY },
      { x: box.maxX, y: box.maxY },
      { x: box.minX, y: box.maxY }
    ];
  }

  function makeBlueprintSvg(project, metrics) {
    const width = 1200;
    const height = 850;
    const pad = 70;
    const titleTop = 690;
    const drawWidth = width - pad * 2;
    const drawHeight = titleTop - pad - 12;
    const points = project.polygon && project.polygon.length >= 3 ? project.polygon : fallbackCenterPolygon(1000, 700);
    const box = bbox(points);
    const scale = Math.min(drawWidth / Math.max(1, box.maxX - box.minX), drawHeight / Math.max(1, box.maxY - box.minY));
    const offsetX = pad + (drawWidth - (box.maxX - box.minX) * scale) / 2;
    const offsetY = pad + (drawHeight - (box.maxY - box.minY) * scale) / 2;
    const map = (point) => ({
      x: offsetX + (point.x - box.minX) * scale,
      y: offsetY + (point.y - box.minY) * scale
    });
    const mapped = points.map(map);
    const polygonPoints = mapped.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const center = centroid(mapped);
    const metricText = metrics
      ? `${formatNumber(metrics.areaSqFt, 0)} sq ft | ${formatNumber(metrics.perimeterFt, 1)} ft perimeter | ${formatNumber(metrics.yards, 2)} yd concrete`
      : "Set scale and outline to calculate";
    const grid = [];
    for (let x = 0; x <= width; x += 40) {
      grid.push(`<line x1="${x}" y1="0" x2="${x}" y2="${titleTop}" />`);
    }
    for (let y = 0; y <= titleTop; y += 40) {
      grid.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" />`);
    }

    const edgeLabels = [];
    if (metrics) {
      for (let i = 0; i < points.length; i += 1) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        const ma = mapped[i];
        const mb = mapped[(i + 1) % mapped.length];
        const lengthFt = distance(a, b) / metrics.pxPerFt;
        if (lengthFt < 2 || i > 13) continue;
        const midX = (ma.x + mb.x) / 2;
        const midY = (ma.y + mb.y) / 2;
        edgeLabels.push(`<text x="${midX}" y="${midY - 8}" text-anchor="middle" class="edge-label">${escapeXml(formatFeet(lengthFt))}</text>`);
      }
    }

    const title = project.customer || "Concrete Work Area";
    const subtitle = [project.address, project.date].filter(Boolean).join(" | ");
    const logo = project.logoDataUrl
      ? `<image href="${escapeXml(project.logoDataUrl)}" x="946" y="718" width="170" height="70" preserveAspectRatio="xMidYMid meet" />`
      : `<text x="1030" y="758" text-anchor="middle" class="company">${escapeXml(project.company || "Company")}</text>`;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <style>
    .bg{fill:#0d3b66}.grid{stroke:#ffffff;stroke-width:1;opacity:.12}.minor{stroke:#8fd3ff;stroke-width:1;opacity:.24}.outline{fill:rgba(143,211,255,.12);stroke:#ffffff;stroke-width:5;stroke-linejoin:round}.point{fill:#8fd3ff;stroke:#fff;stroke-width:2}.label{fill:#fff;font:700 28px Arial,sans-serif}.small{fill:#d8ecff;font:600 18px Arial,sans-serif}.edge-label{fill:#fff;font:700 16px Arial,sans-serif;paint-order:stroke;stroke:#0d3b66;stroke-width:5}.titlebox{fill:#f8fbff;stroke:#97b8d4;stroke-width:2}.dark{fill:#15324a;font:700 23px Arial,sans-serif}.muted{fill:#4c6478;font:600 15px Arial,sans-serif}.company{fill:#15324a;font:800 22px Arial,sans-serif}.disclaimer{fill:#7c3e08;font:700 14px Arial,sans-serif}
  </style>
  <rect class="bg" width="${width}" height="${height}" />
  <g class="grid">${grid.join("")}</g>
  <rect x="${pad}" y="${pad}" width="${drawWidth}" height="${drawHeight}" fill="none" class="minor" />
  <polygon points="${polygonPoints}" class="outline" />
  ${mapped.map((point) => `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="7" class="point" />`).join("")}
  ${edgeLabels.join("")}
  <text x="${center.x.toFixed(1)}" y="${center.y.toFixed(1)}" text-anchor="middle" class="label">${escapeXml(metricText)}</text>
  ${metrics ? `<text x="${pad}" y="${titleTop - 24}" class="small">Overall: ${escapeXml(formatFeet(metrics.widthFt))} wide x ${escapeXml(formatFeet(metrics.depthFt))} deep</text>` : ""}
  <rect x="44" y="${titleTop}" width="1112" height="130" rx="6" class="titlebox" />
  <text x="70" y="728" class="dark">${escapeXml(title)}</text>
  <text x="70" y="758" class="muted">${escapeXml(subtitle || "Blueprint estimate drawing")}</text>
  <text x="70" y="786" class="muted">${escapeXml(project.notes || "")}</text>
  <text x="70" y="812" class="disclaimer">${escapeXml(DISCLAIMER)}</text>
  <text x="595" y="728" class="muted">Thickness: ${escapeXml(formatNumber(Number(project.thicknessInches || 0), 1))} in</text>
  <text x="595" y="758" class="muted">${metrics ? `Mesh: ${project.includeMesh ? `${metrics.meshSheets} sheets` : "not included"}` : "Mesh: pending"}</text>
  <text x="595" y="786" class="muted">${metrics ? `Rebar: ${project.includeRebar ? `${metrics.rebarPieces20} pcs @ 20 ft` : "not included"}` : "Rebar: pending"}</text>
  ${logo}
</svg>`;
  }

  function svgToPngDataUrl(svg, targetWidth, targetHeight) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, targetWidth, targetHeight);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL("image/png"));
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Could not render blueprint"));
      };
      image.src = url;
    });
  }

  function downloadDataUrl(dataUrl, filename) {
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function Button(props) {
    const className = ["btn", props.variant || "", props.className || ""].filter(Boolean).join(" ");
    return h(
      "button",
      {
        type: props.type || "button",
        className,
        disabled: props.disabled,
        title: props.title,
        onClick: props.onClick
      },
      props.children
    );
  }

  function Field(props) {
    return h(
      "div",
      { className: "field" },
      h("label", { htmlFor: props.id }, props.label),
      props.children
    );
  }

  function Toggle(props) {
    return h(
      "div",
      { className: "check-row" },
      h("span", null, props.label),
      h(
        "label",
        { className: "switch" },
        h("input", { type: "checkbox", checked: Boolean(props.checked), onChange: (event) => props.onChange(event.target.checked) }),
        h("span", { className: "slider" })
      )
    );
  }

  function MetricsPanel({ metrics, project }) {
    if (!metrics) {
      return h("div", { className: "notice" }, "Set a known dimension and run auto detect to calculate quantities.");
    }
    return h(
      "div",
      { className: "metric-grid" },
      h("div", { className: "metric" }, h("span", null, "Square footage"), h("strong", null, formatNumber(metrics.areaSqFt, 0))),
      h("div", { className: "metric" }, h("span", null, "Perimeter"), h("strong", null, `${formatNumber(metrics.perimeterFt, 1)} ft`)),
      h("div", { className: "metric" }, h("span", null, "Concrete"), h("strong", null, `${formatNumber(metrics.yards, 2)} yd`)),
      h("div", { className: "metric" }, h("span", null, "Overall"), h("strong", null, `${formatNumber(metrics.widthFt, 1)} x ${formatNumber(metrics.depthFt, 1)} ft`)),
      h(
        "div",
        { className: "metric full" },
        h("span", null, "Reinforcement"),
        h(
          "strong",
          null,
          [
            project.includeMesh ? `${metrics.meshSheets} mesh sheets` : "mesh off",
            project.includeRebar ? `${metrics.rebarPieces20} rebar pieces` : "rebar off"
          ].join(" | ")
        )
      )
    );
  }

  function PhotoStage({ project, mode, setMode, updateProject, showToast }) {
    const canvasRef = useRef(null);
    const stageRef = useRef(null);
    const [drag, setDrag] = useState(null);

    useEffect(() => {
      if (!project.imageDataUrl || !canvasRef.current) return;
      let cancelled = false;
      loadImage(project.imageDataUrl).then((image) => {
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        canvas.width = project.imageWidth || image.width;
        canvas.height = project.imageHeight || image.height;
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      });
      return () => {
        cancelled = true;
      };
    }, [project.imageDataUrl, project.imageWidth, project.imageHeight]);

    function toImagePoint(event) {
      const rect = stageRef.current.getBoundingClientRect();
      return {
        x: clamp(((event.clientX - rect.left) / rect.width) * project.imageWidth, 0, project.imageWidth),
        y: clamp(((event.clientY - rect.top) / rect.height) * project.imageHeight, 0, project.imageHeight)
      };
    }

    function startScalePoint(index, event) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ type: "scale", index });
    }

    function startVertex(index, event) {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ type: "vertex", index });
      setMode("edit");
    }

    function onPointerDown(event) {
      if (!project.imageDataUrl) return;
      if (mode === "scale") {
        const point = toImagePoint(event);
        const nextLine = project.scaleLine.length === 1 ? [project.scaleLine[0], point] : [point];
        updateProject({ scaleLine: nextLine });
        if (nextLine.length === 1) showToast("Tap the second point for the known dimension.");
        if (nextLine.length === 2) showToast("Scale line set. Run auto detect when ready.");
      }
    }

    function onPointerMove(event) {
      if (!drag) return;
      event.preventDefault();
      const point = toImagePoint(event);
      if (drag.type === "vertex") {
        const next = project.polygon.map((item, index) => (index === drag.index ? point : item));
        updateProject({ polygon: next });
      }
      if (drag.type === "scale") {
        const next = project.scaleLine.map((item, index) => (index === drag.index ? point : item));
        updateProject({ scaleLine: next });
      }
    }

    function onPointerUp() {
      setDrag(null);
    }

    const radius = Math.max(8, Math.max(project.imageWidth || 0, project.imageHeight || 0) * 0.008);
    const scaleLabel =
      project.scaleLine.length === 2
        ? {
            x: (project.scaleLine[0].x + project.scaleLine[1].x) / 2,
            y: (project.scaleLine[0].y + project.scaleLine[1].y) / 2
          }
        : null;

    return h(
      "div",
      { className: "stage-shell" },
      h(
        "div",
        { className: "stage-toolbar" },
        h("div", { className: "stage-title" }, h("strong", null, project.imageName || "Work photo"), h("span", null, mode === "scale" ? "Tap two points for scale" : mode === "edit" ? "Drag points to adjust outline" : "Auto outline preview")),
        h(
          "div",
          { className: "tool-strip" },
          Button({ variant: mode === "scale" ? "primary" : "ghost", onClick: () => setMode("scale"), children: "Scale" }),
          Button({ variant: mode === "detect" ? "primary" : "ghost", onClick: () => setMode("detect"), children: "Detect" }),
          Button({ variant: mode === "edit" ? "primary" : "ghost", onClick: () => setMode("edit"), children: "Edit" })
        )
      ),
      h(
        "div",
        { ref: stageRef, className: `stage ${project.imageDataUrl ? "has-image" : ""}` },
        project.imageDataUrl
          ? [
              h("canvas", { key: "canvas", ref: canvasRef, className: "photo-canvas" }),
              h(
                "svg",
                {
                  key: "overlay",
                  className: "stage-overlay",
                  viewBox: `0 0 ${project.imageWidth} ${project.imageHeight}`,
                  preserveAspectRatio: "none",
                  onPointerDown,
                  onPointerMove,
                  onPointerUp,
                  onPointerCancel: onPointerUp
                },
                project.polygon.length >= 3
                  ? h("polygon", { className: "poly-line", points: project.polygon.map((point) => `${point.x},${point.y}`).join(" ") })
                  : null,
                project.polygon.map((point, index) =>
                  h(
                    "g",
                    { key: `v-${index}` },
                    h("circle", {
                      className: "poly-point",
                      cx: point.x,
                      cy: point.y,
                      r: radius,
                      fill: "#26d0ba",
                      stroke: "#ffffff",
                      strokeWidth: Math.max(3, radius * 0.22),
                      onPointerDown: (event) => startVertex(index, event)
                    }),
                    index < 10 ? h("text", { className: "vertex-label", x: point.x + radius, y: point.y - radius, fontSize: radius * 1.8 }, String(index + 1)) : null
                  )
                ),
                project.scaleLine.length === 2
                  ? h("line", {
                      className: "scale-line",
                      x1: project.scaleLine[0].x,
                      y1: project.scaleLine[0].y,
                      x2: project.scaleLine[1].x,
                      y2: project.scaleLine[1].y
                    })
                  : null,
                project.scaleLine.map((point, index) =>
                  h("circle", {
                    key: `s-${index}`,
                    className: "scale-point",
                    cx: point.x,
                    cy: point.y,
                    r: radius * 1.05,
                    fill: "#ffc857",
                    stroke: "#ffffff",
                    strokeWidth: Math.max(3, radius * 0.22),
                    onPointerDown: (event) => startScalePoint(index, event)
                  })
                ),
                scaleLabel
                  ? h(
                      "text",
                      {
                        className: "scale-label",
                        x: scaleLabel.x,
                        y: scaleLabel.y - radius * 1.4,
                        textAnchor: "middle",
                        fontSize: radius * 2.1
                      },
                      `${formatNumber(Number(project.knownFeet || 0), 1)} ft`
                    )
                  : null
              )
            ]
          : h(
              "div",
              { className: "empty-stage" },
              h("div", { className: "empty-icon" }, "BP"),
              h("strong", null, "Add a job photo"),
              h("span", null, "Upload or take a photo to start the blueprint.")
            )
      )
    );
  }

  function SidePanel(props) {
    const {
      project,
      projects,
      metrics,
      mode,
      setMode,
      cvReady,
      busy,
      updateProject,
      handlePhotoFile,
      handleLogoFile,
      loadSample,
      runDetection,
      createNewProject,
      loadProject,
      removeProject,
      exportPng,
      exportPdf,
      simplifyOutline,
      rectangleOutline,
      resetOutline
    } = props;
    const photoInput = useRef(null);
    const cameraInput = useRef(null);
    const logoInput = useRef(null);

    return h(
      "aside",
      { className: "side-panel" },
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Project"), h("span", null, project.date || todayISO())),
        h(
          "div",
          { className: "form-grid" },
          Field({
            id: "customer",
            label: "Customer",
            children: h("input", {
              id: "customer",
              value: project.customer,
              placeholder: "Customer name",
              onChange: (event) => updateProject({ customer: event.target.value })
            })
          }),
          Field({
            id: "address",
            label: "Address",
            children: h("input", {
              id: "address",
              value: project.address,
              placeholder: "Job address",
              onChange: (event) => updateProject({ address: event.target.value })
            })
          }),
          h(
            "div",
            { className: "form-grid two" },
            Field({
              id: "date",
              label: "Date",
              children: h("input", {
                id: "date",
                type: "date",
                value: project.date,
                onChange: (event) => updateProject({ date: event.target.value })
              })
            }),
            Field({
              id: "company",
              label: "Company",
              children: h("input", {
                id: "company",
                value: project.company,
                placeholder: "Company name",
                onChange: (event) => updateProject({ company: event.target.value })
              })
            })
          ),
          h("input", {
            ref: logoInput,
            className: "file-input",
            type: "file",
            accept: "image/*",
            onChange: (event) => handleLogoFile(event.target.files && event.target.files[0])
          }),
          Button({ variant: "ghost", onClick: () => logoInput.current.click(), children: project.logoDataUrl ? "Replace logo" : "Add logo" })
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Photo"), h("span", null, project.imageDataUrl ? "ready" : "needed")),
        h("input", {
          ref: photoInput,
          className: "file-input",
          type: "file",
          accept: "image/*",
          onChange: (event) => handlePhotoFile(event.target.files && event.target.files[0])
        }),
        h("input", {
          ref: cameraInput,
          className: "file-input",
          type: "file",
          accept: "image/*",
          capture: "environment",
          onChange: (event) => handlePhotoFile(event.target.files && event.target.files[0])
        }),
        h(
          "div",
          { className: "button-grid" },
          Button({ variant: "primary", onClick: () => photoInput.current.click(), children: "Upload photo" }),
          Button({ variant: "accent", onClick: () => cameraInput.current.click(), children: "Take photo" })
        ),
        h("div", { style: { height: 10 } }),
        Button({ variant: "ghost", onClick: loadSample, children: "Load sample" }),
        h(
          "div",
          { className: "status-row", style: { marginTop: 12 } },
          h("span", { className: `pill ${cvReady ? "good" : "warn"}` }, cvReady ? "OpenCV ready" : "Canvas fallback"),
          project.detection ? h("span", { className: "pill good" }, `${project.detection.method} ${project.detection.confidence}%`) : h("span", { className: "pill" }, "No outline yet")
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Scale"), h("span", null, project.scaleLine.length === 2 ? "set" : "mark line")),
        h(
          "div",
          { className: "form-grid" },
          Field({
            id: "knownFeet",
            label: "Known length in feet",
            children: h("input", {
              id: "knownFeet",
              type: "number",
              min: "0.1",
              step: "0.1",
              value: project.knownFeet,
              onChange: (event) => updateProject({ knownFeet: Number(event.target.value) })
            })
          }),
          Button({ variant: mode === "scale" ? "primary" : "ghost", onClick: () => setMode("scale"), children: "Mark scale line" })
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Outline"), h("span", null, project.polygon.length ? `${project.polygon.length} points` : "auto")),
        h(
          "div",
          { className: "form-grid" },
          Toggle({
            label: "AI segmentation",
            checked: project.useAiSegmentation,
            onChange: (checked) => updateProject({ useAiSegmentation: checked })
          }),
          Button({
            variant: "primary",
            disabled: busy || !project.imageDataUrl,
            onClick: runDetection,
            children: busy ? "Detecting..." : "Auto detect area"
          }),
          h(
            "div",
            { className: "segmented" },
            h("button", { type: "button", className: mode === "scale" ? "active" : "", onClick: () => setMode("scale") }, "Scale"),
            h("button", { type: "button", className: mode === "detect" ? "active" : "", onClick: () => setMode("detect") }, "Review"),
            h("button", { type: "button", className: mode === "edit" ? "active" : "", onClick: () => setMode("edit") }, "Edit")
          ),
          h(
            "div",
            { className: "button-grid" },
            Button({ variant: "ghost", disabled: project.polygon.length < 4, onClick: simplifyOutline, children: "Simplify" }),
            Button({ variant: "ghost", disabled: project.polygon.length < 3, onClick: rectangleOutline, children: "Rectangle" })
          ),
          Button({ variant: "danger", disabled: !project.polygon.length, onClick: resetOutline, children: "Clear outline" })
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Estimate"), h("span", null, metrics ? "calculated" : "pending")),
        h(
          "div",
          { className: "form-grid" },
          h(
            "div",
            { className: "form-grid two" },
            Field({
              id: "thickness",
              label: "Thickness inches",
              children: h("input", {
                id: "thickness",
                type: "number",
                min: "1",
                step: "0.5",
                value: project.thicknessInches,
                onChange: (event) => updateProject({ thicknessInches: Number(event.target.value) })
              })
            }),
            Field({
              id: "spacing",
              label: "Rebar spacing",
              children: h("input", {
                id: "spacing",
                type: "number",
                min: "6",
                step: "1",
                value: project.rebarSpacingInches,
                onChange: (event) => updateProject({ rebarSpacingInches: Number(event.target.value) })
              })
            })
          ),
          Toggle({ label: "Mesh estimate", checked: project.includeMesh, onChange: (checked) => updateProject({ includeMesh: checked }) }),
          Toggle({ label: "Rebar estimate", checked: project.includeRebar, onChange: (checked) => updateProject({ includeRebar: checked }) }),
          h(MetricsPanel, { metrics, project })
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Export"), h("span", null, "PDF + PNG")),
        h(
          "div",
          { className: "form-grid" },
          Field({
            id: "notes",
            label: "Drawing note",
            children: h("textarea", {
              id: "notes",
              value: project.notes,
              placeholder: "Optional note",
              onChange: (event) => updateProject({ notes: event.target.value })
            })
          }),
          h("div", { className: "notice" }, DISCLAIMER),
          h(
            "div",
            { className: "button-grid" },
            Button({ variant: "primary", disabled: !metrics, onClick: exportPdf, children: "Export PDF" }),
            Button({ variant: "accent", disabled: !metrics, onClick: exportPng, children: "Export PNG" })
          )
        )
      ),
      h(
        "section",
        { className: "panel-section" },
        h("div", { className: "section-header" }, h("h2", null, "Projects"), Button({ variant: "ghost", onClick: createNewProject, children: "New" })),
        h(
          "div",
          { className: "history-list" },
          projects.length
            ? projects.slice(0, 8).map((item) =>
                h(
                  "div",
                  { className: "history-item", key: item.id },
                  h(
                    "button",
                    { type: "button", onClick: () => loadProject(item), className: "history-select" },
                    h("strong", null, item.customer || item.address || "Untitled project"),
                    h("span", null, item.updatedAt ? new Date(item.updatedAt).toLocaleString() : "Saved project")
                  ),
                  h("div", { className: "history-actions" }, Button({ variant: "danger icon-only", title: "Delete project", onClick: () => removeProject(item.id), children: "X" }))
                )
              )
            : h("div", { className: "notice" }, "Saved projects appear here.")
        )
      )
    );
  }

  function App() {
    const [project, setProject] = useState(defaultProject);
    const [projects, setProjects] = useState([]);
    const [mode, setMode] = useState("scale");
    const [busy, setBusy] = useState(false);
    const [toast, setToast] = useState("");
    const [cvReady, setCvReady] = useState(Boolean(window.__opencvReady));
    const toastTimer = useRef(null);

    const metrics = useMemo(() => calculateMetrics(project), [project]);
    const blueprintSvg = useMemo(() => makeBlueprintSvg(project, metrics), [project, metrics]);

    useEffect(() => {
      loadProjects().then(setProjects);
      const onReady = () => setCvReady(true);
      window.addEventListener("opencv-ready", onReady);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.register("service-worker.js").catch(() => {});
      }
      return () => window.removeEventListener("opencv-ready", onReady);
    }, []);

    useEffect(() => {
      const timer = window.setTimeout(async () => {
        const saved = await saveProject(project);
        setProjects((current) => [saved, ...current.filter((item) => item.id !== saved.id)].slice(0, 30));
      }, 650);
      return () => window.clearTimeout(timer);
    }, [project]);

    function showToast(message) {
      setToast(message);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(""), 2600);
    }

    function updateProject(patch) {
      setProject((current) => ({ ...current, ...patch, updatedAt: new Date().toISOString() }));
    }

    async function handlePhotoFile(file) {
      if (!file) return;
      setBusy(true);
      try {
        const normalized = await normalizeImageFile(file, MAX_IMAGE_DIM);
        updateProject({
          imageDataUrl: normalized.dataUrl,
          imageName: normalized.name,
          imageWidth: normalized.width,
          imageHeight: normalized.height,
          polygon: [],
          scaleLine: [],
          detection: null
        });
        setMode("scale");
        showToast("Photo loaded. Mark the known dimension.");
      } catch (error) {
        showToast("Could not load that photo.");
      } finally {
        setBusy(false);
      }
    }

    async function handleLogoFile(file) {
      if (!file) return;
      setBusy(true);
      try {
        const logo = await normalizeImageFile(file, 520);
        updateProject({ logoDataUrl: logo.dataUrl });
        showToast("Logo added.");
      } catch (error) {
        showToast("Could not load that logo.");
      } finally {
        setBusy(false);
      }
    }

    function loadSample() {
      const sample = sampleConcretePhoto();
      updateProject({
        imageDataUrl: sample.dataUrl,
        imageName: sample.name,
        imageWidth: sample.width,
        imageHeight: sample.height,
        scaleLine: sample.scaleLine,
        knownFeet: sample.knownFeet,
        polygon: [],
        detection: null
      });
      setMode("detect");
      showToast("Sample loaded with a 16 ft scale line.");
    }

    async function runDetection() {
      if (!project.imageDataUrl) {
        showToast("Add a photo first.");
        return;
      }
      setBusy(true);
      try {
        const result = await detectConcreteArea(project);
        updateProject({ polygon: result.polygon, detection: result.detection });
        setMode("edit");
        showToast(`Outline created with ${result.detection.method}.`);
      } catch (error) {
        showToast("Auto detect could not finish.");
      } finally {
        setBusy(false);
      }
    }

    function createNewProject() {
      setProject(defaultProject());
      setMode("scale");
      showToast("New project started.");
    }

    function loadProject(item) {
      setProject(item);
      setMode(item.imageDataUrl ? "edit" : "scale");
      showToast("Project loaded.");
    }

    async function removeProject(id) {
      await deleteProject(id);
      const next = await loadProjects();
      setProjects(next);
      if (project.id === id) setProject(defaultProject());
      showToast("Project deleted.");
    }

    function simplifyOutline() {
      const simplified = simplifyClosedPolygon(project.polygon, Math.max(project.imageWidth, project.imageHeight) * 0.01);
      updateProject({ polygon: simplified });
      showToast("Outline simplified.");
    }

    function rectangleOutline() {
      updateProject({ polygon: makeRectangleFromPolygon(project) });
      showToast("Rectangle outline applied.");
    }

    function resetOutline() {
      updateProject({ polygon: [], detection: null });
      showToast("Outline cleared.");
    }

    async function exportPng() {
      if (!metrics) return;
      const dataUrl = await svgToPngDataUrl(makeBlueprintSvg(project, metrics), 2400, 1700);
      downloadDataUrl(dataUrl, `${sanitizeFileName(project.customer || project.address)}-blueprint.png`);
      showToast("PNG exported.");
    }

    async function exportPdf() {
      if (!metrics || !window.jspdf) return;
      const dataUrl = await svgToPngDataUrl(makeBlueprintSvg(project, metrics), 2400, 1700);
      const pdf = new window.jspdf.jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
      pdf.addImage(dataUrl, "PNG", 18, 18, 756, 576);
      pdf.save(`${sanitizeFileName(project.customer || project.address)}-blueprint.pdf`);
      showToast("PDF exported.");
    }

    return h(
      "div",
      { className: "app-shell" },
      h(
        "header",
        { className: "topbar" },
        h("div", { className: "brand" }, h("div", { className: "brand-mark" }, "CB"), h("div", null, h("h1", null, "Concrete Blueprint AI"), h("span", null, "Photo to estimate drawing"))),
        h(
          "div",
          { className: "top-actions" },
          h("span", { className: `pill ${metrics ? "good" : "warn"}` }, metrics ? `${formatNumber(metrics.areaSqFt, 0)} sq ft` : "Needs scale + outline"),
          Button({ variant: "ghost", onClick: createNewProject, children: "New project" }),
          Button({ variant: "primary", disabled: !metrics, onClick: exportPdf, children: "PDF" })
        )
      ),
      h(
        "main",
        { className: "layout" },
        h(
          "div",
          { className: "workspace" },
          h(PhotoStage, { project, mode, setMode, updateProject, showToast }),
          h(
            "section",
            { className: "blueprint-shell" },
            h("div", { className: "blueprint-header" }, h("h2", null, "Blueprint Output"), h("div", { className: "status-row" }, h("span", { className: "pill" }, DISCLAIMER))),
            h("div", { className: "blueprint-preview", dangerouslySetInnerHTML: { __html: blueprintSvg } })
          )
        ),
        h(SidePanel, {
          project,
          projects,
          metrics,
          mode,
          setMode,
          cvReady,
          busy,
          updateProject,
          handlePhotoFile,
          handleLogoFile,
          loadSample,
          runDetection,
          createNewProject,
          loadProject,
          removeProject,
          exportPng,
          exportPdf,
          simplifyOutline,
          rectangleOutline,
          resetOutline
        })
      ),
      toast ? h("div", { className: "toast" }, toast) : null
    );
  }

  ReactDOM.createRoot(document.getElementById("root")).render(h(App));
})();
