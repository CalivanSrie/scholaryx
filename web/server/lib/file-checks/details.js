// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { HttpError } = require('../http');

const HEADER = 'x-scholaryx-keep-details';
const CORE_PART = /^docprops\/core\.xml$/i;
const WORD_NAME = /<(?:[\w-]+:)?(?:creator|lastModifiedBy)\b[^<>]*>\s*[^<\s]/i;
const PDF_AUTHOR = /\/Author[\0\t\n\f\r ]*(?:\((?:\xfe\xff|\\376\\377)?[\0\t\n\f\r ]*(?![)\0\t\n\f\r ])|<[\0\t\n\f\r ]*(?!(?:FEFF)?[\0\t\n\f\r ]*>)[0-9a-f]|\d+[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R\b)/i;
const XMP_START = '<dc:creator';
const XMP_NAME = /<dc:creator\b[^<>]*>(?:\s*<rdf:\w+\b[^<>]*>)*\s*[^<\s]/;

const wordNames = (part, text) => CORE_PART.test(part) && WORD_NAME.test(text);
const pdfNames = (text) => PDF_AUTHOR.test(text) || (text.includes(XMP_START) && XMP_NAME.test(text));

const uploads = new AsyncLocalStorage();
const duringUpload = (req, run) => uploads.run({ keep: req.headers[HEADER] === '1' }, run);

function askAboutDetails(type) {
  const upload = uploads.getStore();
  if (upload && !upload.keep && type.details) throw new HttpError(409, 'file_details');
  return type;
}

module.exports = { wordNames, pdfNames, duringUpload, askAboutDetails, HEADER };
