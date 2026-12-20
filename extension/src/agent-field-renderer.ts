export type RGB = readonly [number, number, number];

export interface FieldRenderer {
  kind: '2d' | 'webgl';
  resize(width: number, height: number, scale: number): void;
  draw(dots: Float32Array, color: RGB): void;
  clear(): void;
}

export function createCanvasRenderer(canvas: HTMLCanvasElement): FieldRenderer | undefined {
  const context = canvas.getContext('2d');
  if (!context) return;
  const bands = 12;
  return {
    kind: '2d',
    resize(width, height, scale) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    },
    draw(dots, color) {
      this.clear();
      context.fillStyle = `rgb(${color.join(' ')})`;
      // Batch dots of similar intensity so even a large grid needs only a few fills.
      const paths = Array.from({ length: bands }, () => new Path2D());
      for (let index = 0; index < dots.length; index += 4) {
        const x = dots[index];
        const y = dots[index + 1];
        const radius = dots[index + 2];
        const path = paths[Math.min(bands - 1, Math.floor(dots[index + 3] * bands))];
        path.moveTo(x + radius, y);
        path.arc(x, y, radius, 0, 2 * Math.PI);
      }
      for (const [band, path] of paths.entries()) {
        context.globalAlpha = (band + 0.5) / bands;
        context.fill(path);
      }
    },
    clear() {
      context.save();
      context.resetTransform();
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.restore();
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
