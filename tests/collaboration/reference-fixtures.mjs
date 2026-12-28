import { readFileSync } from 'node:fs';

const gameSource =
  '<!doctype html><base href="https://archive.invalid/game/"><meta charset=windows-1252><title>Caf\xe9</title>' +
  '<style>body{display:grid;place-content:center;text-align:center;height:100vh;margin:0;' +
  'background:#d9eee7;color:#175047;font:22px system-ui}button{border:0;border-radius:12px;' +
  'background:#126c5a;color:white;padding:12px 36px;font:inherit}</style>' +
  '<h1>Caf\xe9</h1><button id="plus">Collect +1</button><h2 id="points">0</h2>' +
  '<script>try{parent.document.body.dataset.leaked="yes"}catch{document.body.dataset.isolated="yes"}' +
  'document.body.dataset.base=new URL(".",location.href).href;' +
  'points.textContent=localStorage.getItem("demoScore")||0;' +
  'setInterval(()=>document.body.dataset.running="yes",25);' +
  'plus.onclick=()=>localStorage.setItem("demoScore",++points.textContent)</script>';

function tone() {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + rate * 4);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 44; i < bytes.length; i += 2)
    bytes.writeInt16LE(Math.sin((i * Math.PI * 440) / rate) * 600, i);
  return bytes;
}

export async function referenceFixtures(browser) {
  const page = await browser.newPage();
  const { png, webm } = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    const g = canvas.getContext('2d');
    const stream = canvas.captureStream(20);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const done = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (let n = 1; n <= 20; n++) {
      g.fillStyle = '#163946';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = '#cdf3ea';
      g.font = 'bold 32px sans-serif';
      g.fillText('能量补给', 42, 104);
      g.fillStyle = '#45d9af';
      g.fillRect(42, 138, n * 19.8, 17);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach((track) => track.stop());
    return {
      png: canvas.toDataURL().split(',')[1],
      webm: [...new Uint8Array(await new Blob(chunks).arrayBuffer())],
    };
  });
  await page.close();
  // Reuse the same animation both packed and as a glTF with an external buffer.
  const glb = readFileSync('tests/browser/fixtures/triangle.glb');
  const end = 20 + glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, end).toString());
  gltf.buffers[0].uri = 'meshes/triangle.bin';
  return [
    { name: 'triangle.bin', mimeType: 'application/octet-stream', buffer: glb.subarray(end + 8) },
    { name: '三角形.gltf', mimeType: 'model/gltf+json', buffer: Buffer.from(JSON.stringify(gltf)) },
    { name: '独立试玩.html', mimeType: 'text/html', buffer: Buffer.from(gameSource, 'latin1') },
    { name: '界面.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    { name: '不可解码.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('invalid') },
    { name: '音效.wav', mimeType: 'audio/wav', buffer: tone() },
    { name: '进度动画.webm', mimeType: 'video/webm', buffer: Buffer.from(webm) },
    {
      name: '宝石.obj',
      mimeType: 'model/obj',
      buffer: Buffer.from(
        'v 0 1 0\nv -1 0 -1\nv 1 0 -1\nv 0 0 1\nv 0 -1.4 0\n' +
          'f 1 3 2\nf 1 4 3\nf 1 2 4\nf 5 2 3\nf 5 3 4\nf 5 4 2\n',
      ),
    },
    { name: '三角形.glb', mimeType: 'model/gltf-binary', buffer: glb },
    {
      name: '三角形.fbx',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(
        [
          '; FBX 7.4.0 project file\n',
          'FBXHeaderExtension:  {\n',
          '\tFBXHeaderVersion: 1003\n',
          '\tFBXVersion: 7400\n',
          '}\n',
          'Objects:  {\n',
          '\tGeometry: 100, "Geometry::Triangle", "Mesh" {\n',
          '\t\tVertices: *9 {\n',
          '\t\t\ta: -1,-1,0,1,-1,0,0,1,0\n',
          '\t\t}\n',
          '\t\tPolygonVertexIndex: *3 {\n',
          '\t\t\ta: 0,1,-3\n',
          '\t\t}\n',
          '\t}\n',
          '\tModel: 101, "Model::Triangle", "Mesh" {\n',
          '\t\tVersion: 232\n',
          '\t}\n',
          '}\n',
          'Connections:  {\n',
          '\tC: "OO",100,101\n',
          '\tC: "OO",101,0\n',
          '}\n',
        ].join(''),
      ),
    },
    {
      name: '网格.stl',
      mimeType: 'model/stl',
      buffer: Buffer.from(
        'solid demo\nfacet normal 0 0 1\nouter loop\nvertex -1 -1 0\nvertex 1 -1 0\nvertex 0 1 0\n' +
          'endloop\nendfacet\nendsolid demo\n',
      ),
    },
    {
      name: '网格.ply',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(
        'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\n' +
          'element face 1\nproperty list uchar int vertex_indices\nend_header\n-1 -1 0\n1 -1 0\n0 1 0\n3 0 1 2\n',
      ),
    },
    {
      name: '三角形.dae',
      mimeType: 'model/vnd.collada+xml',
      buffer: Buffer.from(
        '<COLLADA version="1.4.1"><asset><up_axis>Y_UP</up_axis></asset>' +
          '<library_geometries><geometry id="g"><mesh><source id="p">' +
          '<float_array id="positions" count="9">-1 -1 0 1 -1 0 0 1 0</float_array>' +
          '<technique_common><accessor source="#positions" count="3" stride="3"/></technique_common></source>' +
          '<vertices id="v"><input semantic="POSITION" source="#p"/></vertices>' +
          '<triangles count="1"><input semantic="VERTEX" source="#v" offset="0"/><p>0 1 2</p></triangles>' +
          '</mesh></geometry></library_geometries><library_visual_scenes><visual_scene id="s">' +
          '<node id="n"><instance_geometry url="#g"/></node></visual_scene></library_visual_scenes>' +
          '<scene><instance_visual_scene url="#s"/></scene></COLLADA>',
      ),
    },
  ];
}
