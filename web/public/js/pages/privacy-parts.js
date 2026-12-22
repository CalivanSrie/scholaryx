export const PRIVACY_PARTS = [
  { id: 'views', feature: 'accessLog', label: 'accesslog.part.views', module: './privacy-views.js' },
  { id: 'notice', feature: 'privacy', label: 'privacy.part.notice', module: './privacy-notice-part.js' },
  { id: 'consent', feature: 'privacy', label: 'privacy.part.consent', module: './privacy-consent.js' },
  { id: 'requests', feature: 'privacy', label: 'privacy.part.requests', module: './privacy-requests.js' },
  { id: 'export', feature: 'dataExport', label: 'dataexport.part.export', module: './privacy-export.js' },
  { id: 'retention', feature: 'retention', label: 'retention.part.retention', module: './privacy-retention.js' },
];
