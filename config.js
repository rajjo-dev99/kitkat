// Change the app's name here (and in index.html's <title> and manifest.webmanifest).
export const APP_NAME = 'KitKat';

export const RATE = 44100;

// The audio engine (ONNX Runtime Web). Both addresses serve the same files.
export const ORT_BASES = [
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
  'https://unpkg.com/onnxruntime-web@1.31.1/dist/',
];

const DEMUCS = 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd/';
const SPLEETER = 'https://huggingface.co/Best-Practice/spleeter-4stems-onnx/resolve/486643021f18a4d057d282fff1d11b89a30e9887/';

// Each file has a list of addresses, tried in order. To host the models in your
// own repo, put the files in a models/ folder and add e.g. './models/htdemucs_fp16.onnx'
// as the first address.
export const MODES = {
  best: {
    label: 'Best',
    note: 'Cleanest layers.',
    kind: 'demucs',
    stems: ['drums', 'bass', 'other', 'vocals'],
    files: [{ bytes: 85034606, urls: [DEMUCS + 'htdemucs_fp16.onnx'] }],
  },
  six: {
    label: 'Six layers',
    note: 'Adds guitar and piano.',
    kind: 'demucs',
    stems: ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'],
    files: [{ bytes: 55845005, urls: [DEMUCS + 'htdemucs_6s_fp16.onnx'] }],
  },
  fast: {
    label: 'Fast',
    phone: true,
    note: 'Quickest, with rougher layers.',
    kind: 'spleeter',
    stems: ['drums', 'bass', 'other', 'vocals'],
    files: [['drums', 19681063], ['bass', 19681062], ['other', 19681063], ['vocals', 19681064]].map(([s, bytes]) => ({
      bytes, urls: [`${SPLEETER}${s}.wide.fp16.onnx`],
    })),
  },
};

// Order and names of the lanes on screen.
export const STEMS = {
  vocals: { name: 'Vocals' },
  drums: { name: 'Drums' },
  bass: { name: 'Bass' },
  guitar: { name: 'Guitar' },
  piano: { name: 'Piano' },
  other: { name: 'Music' },
};
