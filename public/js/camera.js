export class FaceCameraController {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.intervalId = null;
    this.detector = typeof window.FaceDetector === 'function'
      ? new window.FaceDetector({ fastMode: true, maxDetectedFaces: 2 })
      : null;
    this.lastAnalysis = {
      faceDetected: false,
      score: 0,
      brightness: 0,
      message: 'Kamera belum aktif',
    };
    this.onAnalysis = null;
  }

  async start(videoEl, onAnalysis) {
    this.stop();
    this.videoEl = videoEl;
    this.onAnalysis = onAnalysis;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Browser tidak mendukung akses kamera (getUserMedia). Gunakan Mode Kamera Uji untuk simulasi.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });

    videoEl.srcObject = this.stream;
    await videoEl.play();

    this.intervalId = setInterval(() => this.analyzeFrame(), 450);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }

  async analyzeFrame() {
    if (!this.videoEl || this.videoEl.readyState < 2) return;
    const vw = this.videoEl.videoWidth || 320;
    const vh = this.videoEl.videoHeight || 240;

    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = Math.round((160 * vh) / vw);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(this.videoEl, 0, 0, canvas.width, canvas.height);

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let totalLuma = 0;
    let centerSkin = 0;
    let centerPixels = 0;

    const minX = Math.floor(canvas.width * 0.28);
    const maxX = Math.floor(canvas.width * 0.72);
    const minY = Math.floor(canvas.height * 0.16);
    const maxY = Math.floor(canvas.height * 0.82);

    for (let y = 0; y < canvas.height; y += 2) {
      for (let x = 0; x < canvas.width; x += 2) {
        const i = (y * canvas.width + x) * 4;
        const r = imgData[i];
        const g = imgData[i + 1];
        const b = imgData[i + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        totalLuma += luma;

        if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
          centerPixels++;
          // Broad skin-tone / face-presence chrominance check
          const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
          const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
          if (luma > 45 && cb >= 77 && cb <= 135 && cr >= 130 && cr <= 178) {
            centerSkin++;
          }
        }
      }
    }

    const avgBrightness = Math.round(totalLuma / ((canvas.width / 2) * (canvas.height / 2)));
    const skinRatio = centerPixels > 0 ? centerSkin / centerPixels : 0;

    let nativeFace = false;
    if (this.detector) {
      try {
        const faces = await this.detector.detect(this.videoEl);
        nativeFace = Array.isArray(faces) && faces.length > 0;
      } catch {
        nativeFace = false;
      }
    }

    const heuristicFace = skinRatio >= 0.14 && avgBrightness >= 42;
    const faceDetected = nativeFace || heuristicFace;
    let score = Math.round(
      Math.min(98, (nativeFace ? 55 : 38) + Math.min(35, skinRatio * 120) + (avgBrightness > 65 ? 10 : 0))
    );
    if (!faceDetected) score = Math.min(48, Math.round(skinRatio * 100));

    let message = 'Posisikan wajah di dalam oval';
    if (avgBrightness < 42) {
      message = 'Pencahayaan terlalu gelap';
    } else if (faceDetected) {
      message = `Wajah Terdeteksi • Kualitas ${score}%`;
    }

    this.lastAnalysis = {
      faceDetected,
      score,
      brightness: avgBrightness,
      message,
    };
    if (typeof this.onAnalysis === 'function') {
      this.onAnalysis(this.lastAnalysis);
    }
  }

  captureWatermarked({ userName, nip, assignmentCode, lat, lon, distanceMeters, timeLabel }) {
    if (!this.videoEl || this.videoEl.readyState < 2) {
      throw new Error('Kamera belum siap untuk mengambil gambar.');
    }

    const width = 640;
    const height = Math.round((640 * (this.videoEl.videoHeight || 480)) / (this.videoEl.videoWidth || 640));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // Mirror horizontally to match selfie viewfinder
    ctx.save();
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.videoEl, 0, 0, width, height);
    ctx.restore();

    stampWatermark(ctx, width, height, {
      userName,
      nip,
      assignmentCode,
      lat,
      lon,
      distanceMeters,
      timeLabel,
    });

    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.86),
      faceDetected: this.lastAnalysis.faceDetected,
      faceScore: Math.max(this.lastAnalysis.score, this.lastAnalysis.faceDetected ? 80 : 55),
    };
  }
}

/**
 * Generates a synthetic selfie snapshot with live metadata watermark
 * when testing on a device without a physical webcam.
 */
export function generateTestFaceCapture({ userName, nip, assignmentCode, lat, lon, distanceMeters, timeLabel }) {
  const width = 640;
  const height = 480;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(1, '#134e4a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Stylized portrait silhouette
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.arc(width / 2, 175, 68, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#cbd5e1';
  ctx.beginPath();
  ctx.ellipse(width / 2, 340, 115, 95, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  const initials = String(userName || 'PT')
    .split(' ')
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 40px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(initials, width / 2, 190);
  ctx.textAlign = 'left';

  ctx.fillStyle = 'rgba(245, 158, 11, 0.9)';
  ctx.fillRect(16, 16, 215, 30);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 13px monospace';
  ctx.fillText('MODE KAMERA SIMULASI', 26, 36);

  stampWatermark(ctx, width, height, {
    userName,
    nip,
    assignmentCode,
    lat,
    lon,
    distanceMeters,
    timeLabel,
  });

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.88),
    faceDetected: true,
    faceScore: 88,
  };
}

function stampWatermark(ctx, width, height, meta) {
  const barH = 74;
  ctx.fillStyle = 'rgba(2, 6, 23, 0.76)';
  ctx.fillRect(0, height - barH, width, barH);

  ctx.fillStyle = '#34d399';
  ctx.font = 'bold 14px monospace';
  ctx.fillText(
    `${meta.userName} (${meta.nip}) • ${meta.assignmentCode || 'LUAR KANTOR'}`,
    16,
    height - 48
  );

  ctx.fillStyle = '#f8fafc';
  ctx.font = '13px monospace';
  const coordText = meta.lat !== null && meta.lon !== null
    ? `${Number(meta.lat).toFixed(6)}, ${Number(meta.lon).toFixed(6)} (Jarak ${meta.distanceMeters ?? '-'} m)`
    : 'Koordinat belum terkunci';
  ctx.fillText(`GPS: ${coordText}`, 16, height - 28);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '12px monospace';
  ctx.fillText(`Waktu: ${meta.timeLabel}`, 16, height - 10);
}
