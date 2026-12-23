export type RGB = readonly [number, number, number];

export interface FieldRenderer {
  kind: '2d' | 'webgl';
  resize(width: number, height: number, scale: number): void;
  draw(dots: Float32Array, color: RGB): void;
  clear(): void;
}

const opacitySteps = 12;
// Dots are placed to 1/8 and sized to 1/32 of a device pixel.
const placeSteps = 8;
const sizeSteps = 32;

interface Stamp {
  left: number;
  top: number;
  width: number;
  height: number;
  coverage: Uint8Array;
}

/** How much of each device pixel a circle covers, from 0 to 255. `x` and `y` place its centre in pixel 0, 0. */
function circleStamp(radius: number, x: number, y: number): Stamp {
  const left = Math.floor(x - radius);
  const top = Math.floor(y - radius);
  const width = Math.ceil(x + radius) - left;
  const height = Math.ceil(y + radius) - top;
  const coverage = new Uint8Array(width * height);
  const lines = 16;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const start = left + col - x;
      let covered = 0;
      for (let line = 0; line < lines; line++) {
        const dy = top + row + (line + 0.5) / lines - y;
        const half = Math.sqrt(Math.max(0, radius * radius - dy * dy));
        covered += Math.max(0, Math.min(start + 1, half) - Math.max(start, -half));
      }
      coverage[row * width + col] = Math.round(255 * covered / lines);
    }
  }
  return { left, top, width, height, coverage };
}

/**
 * Writes the dots into one reused pixel buffer. Canvas shapes would leave Chrome thousands of path segments
 * per frame, which it frees late.
 */
export function createCanvasRenderer(canvas: HTMLCanvasElement): FieldRenderer | undefined {
  const context = canvas.getContext('2d');
  if (!context) return;
  let ratio = 1;
  let image: ImageData | undefined;
  let pixels = new Int32Array();
  const stamps: Stamp[][] = [];

  function stampFor(size: number, x: number, y: number) {
    const places = stamps[size] ??= [];
    return places[y * placeSteps + x] ??= circleStamp(size / sizeSteps, x / placeSteps, y / placeSteps);
  }

  return {
    kind: '2d',
    resize(width, height, scale) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ratio = scale;
      // A page can have no size, which ImageData refuses.
      image = canvas.width && canvas.height ? new ImageData(canvas.width, canvas.height) : undefined;
      pixels = image ? new Int32Array(image.data.buffer) : new Int32Array();
    },
    draw(dots, [red, green, blue]) {
      if (!image) return;
      const { width, height } = image;
      const ink = blue << 16 | green << 8 | red;
      pixels.fill(0);
      for (let index = 0; index < dots.length; index += 4) {
        const x = Math.round(dots[index] * ratio * placeSteps);
        const y = Math.round(dots[index + 1] * ratio * placeSteps);
        const column = Math.floor(x / placeSteps);
        const line = Math.floor(y / placeSteps);
        const stamp = stampFor(
          Math.round(dots[index + 2] * ratio * sizeSteps), x - column * placeSteps, y - line * placeSteps,
        );
        const step = Math.min(opacitySteps - 1, Math.floor(dots[index + 3] * opacitySteps));
        const opacity = (step + 0.5) / opacitySteps / 255;
        const left = column + stamp.left;
        const top = line + stamp.top;
        const right = Math.min(stamp.width, width - left);
        const bottom = Math.min(stamp.height, height - top);
        for (let row = Math.max(0, -top); row < bottom; row++) {
          for (let col = Math.max(0, -left); col < right; col++) {
            const at = (top + row) * width + left + col;
            const below = pixels[at] >>> 24;
            const alpha = below + (255 - below) * opacity * stamp.coverage[row * stamp.width + col] + 0.5;
            pixels[at] = alpha << 24 | ink;
          }
        }
      }
      context.putImageData(image, 0, 0);
    },
    clear() {
      context.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}

export function createWebGLRenderer(canvas: HTMLCanvasElement): FieldRenderer | undefined {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return;
  const vertex = compileShader(gl, gl.VERTEX_SHADER, `
    attribute vec4 dot;
    uniform vec2 size;
    uniform float scale;
    varying float opacity;
    void main() {
      gl_Position = vec4(dot.xy / size * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
      gl_PointSize = 2.0 * dot.z * scale + 1.0;
      opacity = dot.w;
    }
  `);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, `
    precision mediump float;
    uniform vec3 ink;
    varying float opacity;
    void main() {
      float coverage = 1.0 - smoothstep(0.25, 0.5, distance(gl_PointCoord, vec2(0.5)));
      gl_FragColor = vec4(ink, coverage * opacity);
    }
  `);
  const program = gl.createProgram();
  if (!vertex || !fragment || !program) return;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

  const buffer = gl.createBuffer();
  if (!buffer) return;
  const dot = gl.getAttribLocation(program, 'dot');
  const ink = gl.getUniformLocation(program, 'ink');
  const size = gl.getUniformLocation(program, 'size');
  const ratio = gl.getUniformLocation(program, 'scale');
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.vertexAttribPointer(dot, 4, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(dot);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  return {
    kind: 'webgl',
    resize(width, height, scale) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, width, height);
      gl.uniform1f(ratio, scale);
    },
    draw(dots, color) {
      this.clear();
      gl.uniform3f(ink, color[0] / 255, color[1] / 255, color[2] / 255);
      gl.bufferData(gl.ARRAY_BUFFER, dots, gl.STREAM_DRAW);
      gl.drawArrays(gl.POINTS, 0, dots.length / 4);
    },
    clear() {
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
  };
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
}
