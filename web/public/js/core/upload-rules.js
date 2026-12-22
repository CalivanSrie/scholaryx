// What each kind of upload accepts. Mirrors POLICIES in server/lib/uploads.js; the server has the final say.
// Photos are converted to WebP here before sending (core/image-webp.js, loaded only when a photo is chosen).

const MB = 1024 * 1024;
const PDF = ['application/pdf'];
const DOCX = ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
const PHOTOS = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_PHOTO_IN = 50 * MB; // a photo straight from a camera, before it is made smaller

export const UPLOAD_RULES = {
  student: { files: PDF, photos: PHOTOS, accept: '.pdf,application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif', maxBytes: 10 * MB, maxSide: 2560, rulesKey: 'files.rules' },
  issued: { files: PDF, photos: [], accept: '.pdf,application/pdf', maxBytes: 10 * MB, rulesKey: 'files.rulesIssued' },
  form: { files: [...PDF, ...DOCX], photos: [], accept: `.pdf,.docx,${PDF[0]},${DOCX[0]}`, maxBytes: 10 * MB, rulesKey: 'staff.items.fileRules' },
  // Profile picture: the chosen photo may be up to 10 MB. It is cropped, made 512 × 512 and turned into
  // WebP on this device; only that small WebP (2 MB at most, usually under 100 KB) is sent and saved.
  avatar: { files: [], photos: PHOTOS, accept: PHOTOS.join(','), maxPhotoIn: 10 * MB, maxBytes: 2 * MB, maxSide: 512, square: true, rulesKey: 'avatar.rules' },
  // Front page banner: any photo up to 20 MB, made at most 2400 px wide and turned into WebP here.
  banner: { files: [], photos: PHOTOS, accept: PHOTOS.join(','), maxPhotoIn: 20 * MB, maxBytes: 3 * MB, maxSide: 2400, rulesKey: 'admin.landing.bannerRules' },
  // University pages: pictures become WebP here; clips must already be WebM (checked again on the server).
  siteImage: { files: [], photos: PHOTOS, accept: PHOTOS.join(','), maxPhotoIn: 30 * MB, maxBytes: 5 * MB, maxSide: 2400, rulesKey: 'siteEdit.imageRules' },
  siteVideo: { files: ['video/webm'], photos: [], accept: '.webm,video/webm', maxBytes: 100 * MB, rulesKey: 'siteEdit.videoRules' },
  siteFile: { files: PDF, photos: [], accept: '.pdf,application/pdf', maxBytes: 20 * MB, rulesKey: 'siteEdit.fileRules' },
  thesisFile: { files: PDF, photos: [], accept: '.pdf,application/pdf', maxBytes: 50 * MB, rulesKey: 'thesis.finalFile' },
  submission: { files: [...PDF, ...DOCX], photos: PHOTOS, accept: `.pdf,.docx,${PDF[0]},${DOCX[0]},${PHOTOS.join(',')}`, maxPhotoIn: 30 * MB, maxBytes: 20 * MB, maxSide: 4096, rulesKey: 'assignments.fileRules' },
  issuePhoto: { files: [], photos: PHOTOS, accept: PHOTOS.join(','), maxPhotoIn: 30 * MB, maxBytes: 5 * MB, maxSide: 2560, rulesKey: 'issues.photoRules' },
};

// Names with a code extension anywhere ("photo.jpg.json.js") are refused before anything is sent.
// Mirrors UNSAFE_NAME in server/lib/uploads.js, which checks again.
const UNSAFE_NAME = /\.(m?js|cjs|jsx|tsx?|html?|xhtml|shtml|svgz?|xml|xsl|json|php\d?|phtml|phar|aspx?|jsp|cgi|exe|dll|bat|cmd|com|msi|msp|scr|cpl|ps1|psm1|vbs|vbe|wsf|wsh|hta|sh|bash|zsh|py|pyc|pl|rb|jar|class|apk|app|lnk|url|reg|inf|swf|iso|img)(?=\.|\s*$)/i;

class UploadProblem extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** The real type from the first bytes, so a renamed file is caught before sending. */
async function sniff(file) {
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...b);
  if (text.startsWith('%PDF-')) return 'application/pdf';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return DOCX[0];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && text.slice(1, 4) === 'PNG') return 'image/png';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm'; // checked as WebM on the server
  if (text.slice(4, 8) === 'ftyp') return 'image/heic'; // HEIC/HEIF photos from iPhone
  return '';
}

/**
 * Checks a chosen file for one kind of upload and returns what to send:
 * the same file (PDF, Word) or a new WebP made from the photo.
 * @throws {UploadProblem} code: file_name_unsafe | file_type_not_allowed | file_too_large | empty_file | image_unreadable
 */
export async function prepareUpload(file, purpose) {
  const rules = UPLOAD_RULES[purpose];
  if (UNSAFE_NAME.test(file.name || '')) throw new UploadProblem('file_name_unsafe');
  if (!file.size) throw new UploadProblem('empty_file');
  const type = await sniff(file);
  if (rules.photos.includes(type) || (type === 'image/heic' && rules.photos.length)) {
    if (file.size > (rules.maxPhotoIn || MAX_PHOTO_IN)) throw new UploadProblem('file_too_large');
    const { toWebp } = await import('./image-webp.js');
    return toWebp(file, { maxSide: rules.maxSide, maxBytes: rules.maxBytes, square: rules.square });
  }
  if (!rules.files.includes(type)) throw new UploadProblem('file_type_not_allowed');
  if (file.size > rules.maxBytes) throw new UploadProblem('file_too_large');
  return file;
}
