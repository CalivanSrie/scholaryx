export const MENU_GROUPS = [
  { id: 'home', label: 'menu.group.home', icon: 'home' },
  { id: 'me', label: 'menu.group.me', icon: 'user' },
  { id: 'study', label: 'menu.group.study', icon: 'book' },
  { id: 'results', label: 'menu.group.results', icon: 'cap' },
  { id: 'money', label: 'menu.group.money', icon: 'coins' },
  { id: 'requests', label: 'menu.group.requests', icon: 'docs' },
  { id: 'services', label: 'menu.group.services', icon: 'grid' },
  { id: 'manage', label: 'menu.group.manage', icon: 'chart' },
  { id: 'account', label: 'menu.group.account', icon: 'settings' },
];

const academicStaff = (can) => can('academics.manage') || can('academics.view');
const studentKind = (can) => !(can('admin.settings') || can('staff.requests') || can('staff.content') || can('sign.requests'));

export const MENU_ITEMS = [
  { id: 'home', href: '/home', icon: 'home', label: 'nav.home', group: 'home', pages: ['home'], show: (can) => studentKind(can) },
  { id: 'teacher-home', href: '/teacher', icon: 'home', label: 'nav.teacherHome', group: 'home', pages: ['teacher'], hash: '', feature: 'signatures', show: (can) => can('sign.requests') },
  { id: 'admin-home', href: '/console', icon: 'home', label: 'nav.adminHome', group: 'home', pages: ['admin'], hash: '', show: (can) => ['admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org'].some((k) => can(k)) },
  { id: 'staff-requests', href: '/staff', icon: 'clipboard', label: 'nav.requests', group: 'home', pages: ['staff'], hash: '', feature: 'requests', show: (can) => can('staff.requests') },
  { id: 'announcements', href: '/announcements', icon: 'megaphone', label: 'announcements.nav', group: 'home', pages: ['announcements'], feature: 'announcements', show: (can, me) => Boolean(me.announcements && me.announcements.read) },

  { id: 'record', href: '/record', icon: 'form', label: 'records.nav', group: 'me', pages: ['record'], feature: 'studentRecords', show: (can, me) => Boolean(me.records && me.records.own) },
  { id: 'record-find', href: '/record', icon: 'users', label: 'recpage.navFind', group: 'me', pages: ['record'], feature: 'studentRecords', show: (can, me) => !(me.records && me.records.own) && (can('records.view') || can('records.income') || Boolean(me.records && me.records.advisor)) },
  { id: 'advisor', href: '/advisor', icon: 'user', label: 'advisors.navMine', group: 'me', pages: ['advisor'], feature: 'advisors', show: (can, me) => Boolean(me.advisors && me.advisors.own) },
  { id: 'advisees', href: '/advisees', icon: 'users', label: 'advisors.navAdvisees', group: 'me', pages: ['advisees'], hash: '', feature: 'advisors', show: (can, me) => Boolean(me.advisors && (me.advisors.advising || me.advisors.times)) },
  { id: 'sign-ins', href: '/sign-ins', icon: 'clock', label: 'signins.pageTitle', group: 'me', pages: ['sign-ins'], feature: 'signInStats', show: (can, me) => Boolean(me.user) },
  { id: 'privacy', href: '/privacy', icon: 'shield', label: 'privacy.nav', group: 'me', pages: ['privacy'], show: (can, me) => Boolean((me.accessLog && me.accessLog.own) || me.privacy || me.dataExport || me.retention) },

  { id: 'enrolled', href: '/academics', icon: 'book', label: 'academics.nav.enrolled', short: 'nav.bar.courses', group: 'study', pages: ['academics'], feature: 'academics', show: (can, me) => !academicStaff(can) && Boolean(me.academics && me.academics.enrolled) },
  { id: 'teaching-mine', href: '/academics#mine', icon: 'users', label: 'academics.nav.mine', group: 'study', pages: ['academics'], hash: '#mine', feature: 'academics', show: (can, me) => Boolean(me.academics && me.academics.teaching) },
  { id: 'academic-records', href: '/academics', icon: 'cap', label: 'academics.nav.records', group: 'study', pages: ['academics'], hash: '', feature: 'academics', show: (can) => academicStaff(can) },
  { id: 'teaching', href: '/teacher#teaching', icon: 'calendar', label: 'nav.teaching', group: 'study', pages: ['teacher'], hash: '#teaching', feature: 'timetable', show: (can, me) => Boolean(me.teaches) },
  { id: 'admin-timetable', href: '/console#timetable', icon: 'calendar', label: 'nav.timetable', group: 'study', pages: ['admin'], hash: '#timetable', feature: 'timetable', show: (can) => can('admin.settings') && !can('staff.requests') },

  { id: 'class-timetable', href: '/class-timetable', icon: 'calendar', label: 'classtime.pageTitle', group: 'study', pages: ['class-timetable'], feature: 'academics', show: (can, me) => Boolean(me.academics && me.academics.enrolled) },
  { id: 'grade-entry', href: '/grade-entry', icon: 'pen', label: 'gradestaff.navEntry', group: 'study', pages: ['grade-entry'], feature: 'grades', show: (can, me) => Boolean(me.grades && me.grades.teaching) },
  { id: 'grade-office', href: '/grade-office', icon: 'clipboard', label: 'gradestaff.navOffice', group: 'study', pages: ['grade-office'], feature: 'grades', show: (can, me) => Boolean(me.grades && me.grades.office) },
  { id: 'grades', href: '/grades', icon: 'cap', label: 'gradepage.nav', group: 'results', pages: ['grades'], feature: 'grades', show: (can, me) => Boolean(me.grades && me.grades.own) },
  { id: 'registration', href: '/registration#register', icon: 'pen', label: 'registration.nav', group: 'study', pages: ['registration'], hash: '#register', feature: 'registration', show: (can, me) => Boolean(me.registration && me.registration.own) },
  { id: 'registration-results', href: '/registration#results', icon: 'book', label: 'registration.navResults', group: 'study', pages: ['registration'], hash: '#results', feature: 'registration', show: (can, me) => Boolean(me.registration && me.registration.own) },
  { id: 'registration-office', href: '/registration-office', icon: 'clipboard', label: 'registration.navOffice', group: 'study', pages: ['registration-office'], feature: 'registration', show: (can, me) => Boolean(me.registration && me.registration.office) },
  { id: 'exam-office', href: '/exam-office', icon: 'calendar', label: 'exams.navOffice', group: 'study', pages: ['exam-office'], feature: 'examTimetable', show: (can, me) => Boolean(me.exams && me.exams.office) },
  { id: 'absences', href: '/absences', icon: 'clock', label: 'absences.nav', group: 'study', pages: ['absences'], feature: 'absences', show: (can, me) => Boolean(me.absences && (me.absences.own || me.absences.teacher || me.absences.office)) },
  { id: 'attendance', href: '/attendance', icon: 'clock', label: 'attendance.nav', group: 'study', pages: ['attendance', 'attend'], feature: 'attendance', show: (can, me) => Boolean(me.attendance && (me.attendance.own || me.attendance.teaching || me.attendance.office)) },
  { id: 'assignments', href: '/assignments', icon: 'docs', label: 'assignments.nav', group: 'study', pages: ['assignments'], feature: 'assignments', show: (can, me) => Boolean(me.assignments && (me.assignments.own || me.assignments.teaching)) },
  { id: 'evaluation', href: '/evaluation', icon: 'form', label: 'evaluation.nav', group: 'study', pages: ['evaluation'], feature: 'evaluation', show: (can, me) => Boolean(me.evaluation && (me.evaluation.own || me.evaluation.teaching)) },
  { id: 'evaluation-office', href: '/evaluation-office', icon: 'clipboard', label: 'evaluation.navOffice', group: 'study', pages: ['evaluation-office'], feature: 'evaluation', show: (can, me) => Boolean(me.evaluation && me.evaluation.office) },
  { id: 'graduation', href: '/graduation', icon: 'cap', label: 'graduation.nav', group: 'results', pages: ['graduation'], hash: '', feature: 'graduation', show: (can, me) => Boolean(me.graduation && me.graduation.own) },
  { id: 'graduation-office', href: '/graduation#applications', icon: 'clipboard', label: 'graduation.navOffice', group: 'results', pages: ['graduation'], hash: '#applications', feature: 'graduation', show: (can, me) => Boolean(me.graduation && me.graduation.office) },
  { id: 'graduation-advisor', href: '/graduation#student', icon: 'cap', label: 'graduation.navAdvisor', group: 'results', pages: ['graduation'], hash: '#student', feature: 'graduation', show: (can, me) => Boolean(me.graduation && me.graduation.advisor) },
  { id: 'standing', href: '/standing', icon: 'chart', label: 'standing.nav', group: 'results', pages: ['standing'], feature: 'academicStanding', show: (can, me) => Boolean(me.standing && me.standing.office) },
  { id: 'competency', href: '/competency', icon: 'book', label: 'competency.nav', group: 'results', pages: ['competency'], hash: '', feature: 'competency', show: (can, me) => Boolean(me.competency && me.competency.own) },
  { id: 'competency-office', href: '/competency#office', icon: 'clipboard', label: 'competency.navOffice', group: 'results', pages: ['competency'], hash: '#office', feature: 'competency', show: (can, me) => Boolean(me.competency && me.competency.office) },
  { id: 'class-lists', href: '/class-lists', icon: 'users', label: 'classlists.nav', group: 'study', pages: ['class-lists'], feature: 'classLists', show: (can, me) => Boolean(me.classLists && (me.classLists.own || me.classLists.staff)) },
  { id: 'teaching-timetables', href: '/teaching-timetables', icon: 'calendar', label: 'teachtime.pageTitle', group: 'study', pages: ['teaching-timetables'], feature: 'academics', show: (can, me) => Boolean(me.user) },

  { id: 'credit-transfer', href: '/credit-transfer', icon: 'book', label: 'transfer.nav', group: 'results', pages: ['credit-transfer'], feature: 'creditTransfer', show: (can, me) => Boolean(me.transfer && (me.transfer.own || me.transfer.office)) },
  { id: 'thesis', href: '/thesis', icon: 'cap', label: 'thesis.nav', group: 'results', pages: ['thesis'], feature: 'thesis', show: (can, me) => Boolean(me.thesis && (me.thesis.own || me.thesis.supervising || me.thesis.office)) },

  { id: 'scholarships', href: '/scholarships', icon: 'star', label: 'scholarships.nav', group: 'money', pages: ['scholarships'], feature: 'scholarships', show: (can, me) => Boolean(me.scholarships && (me.scholarships.apply || me.scholarships.own)) },
  { id: 'scholarships-office', href: '/scholarships-office', icon: 'clipboard', label: 'scholarships.navOffice', group: 'money', pages: ['scholarships-office'], feature: 'scholarships', show: (can, me) => Boolean(me.scholarships && (me.scholarships.office || me.scholarships.reviewing || me.scholarships.award)) },

  { id: 'documents', href: '/hub', icon: 'docs', label: 'nav.documents', group: 'requests', pages: ['hub', 'request'], feature: ['documents', 'requests'], show: (can) => can('requests.own') || studentKind(can) },
  { id: 'status', href: '/status', icon: 'clock', label: 'nav.status', short: 'nav.bar.status', group: 'requests', pages: ['status'], feature: 'requests', show: (can) => can('requests.own') || studentKind(can) },
  { id: 'sign', href: '/sign', icon: 'pen', label: 'nav.toSign', group: 'requests', pages: ['sign'], feature: 'signatures', show: (can) => can('sign.requests') },
  { id: 'staff-news', href: '/staff#news', icon: 'megaphone', label: 'nav.news', short: 'nav.bar.news', group: 'requests', pages: ['staff'], hash: '#news', feature: 'announcements', show: (can, me) => can('staff.content') || Boolean(me.announcements && me.announcements.post) },
  { id: 'staff-forms', href: '/staff#items', icon: 'docs', label: 'nav.forms', group: 'requests', pages: ['staff'], hash: '#items', feature: ['documents', 'requests'], show: (can) => can('staff.content') },
  { id: 'integrity', href: '/integrity', icon: 'shield', label: 'integrity.nav', group: 'requests', pages: ['integrity'], feature: 'integrity', show: (can, me) => Boolean(me.integrity && (me.integrity.own || me.integrity.reporter || me.integrity.office)) },
  { id: 'certificates', href: '/certificates', icon: 'print', label: 'docgen.nav', group: 'requests', pages: ['certificates'], feature: 'docgen', show: (can) => can('docgen.issue') },

  { id: 'fees', href: '/fees', icon: 'coins', label: 'fees.nav', group: 'money', pages: ['fees'], hash: '', feature: 'fees', show: (can, me) => Boolean(me.fees && me.fees.own) },
  { id: 'fees-invoices', href: '/fees#outstanding', icon: 'print', label: 'fees.navInvoices', group: 'money', pages: ['fees'], hash: '#outstanding', feature: 'fees', show: (can, me) => Boolean(me.fees && me.fees.own) },
  { id: 'fees-receipts', href: '/fees#receipts', icon: 'docs', label: 'fees.navReceipts', group: 'money', pages: ['fees'], hash: '#receipts', feature: 'fees', show: (can, me) => Boolean(me.fees && me.fees.own) },
  { id: 'fees-graduation', href: '/fees#graduation', icon: 'cap', label: 'fees.navGraduation', group: 'money', pages: ['fees'], hash: '#graduation', feature: 'fees', show: (can, me) => Boolean(me.fees && me.fees.graduation) },
  { id: 'fees-office', href: '/fees-office', icon: 'chart', label: 'fees.navOffice', group: 'money', pages: ['fees-office'], feature: 'fees', show: (can, me) => Boolean(me.fees && me.fees.office) },

  { id: 'advisors-office', href: '/advisees#office', icon: 'chart', label: 'advisors.navOffice', group: 'services', pages: ['advisees'], hash: '#office', feature: 'advisors', show: (can, me) => Boolean(me.advisors && me.advisors.office) },
  { id: 'activities', href: '/activities', icon: 'calendar', label: 'activities.nav', group: 'services', pages: ['activities'], feature: 'activities', show: (can, me) => Boolean(me.activities && (me.activities.join || me.activities.hours)) },
  { id: 'activities-office', href: '/activities-office', icon: 'qr', label: 'activities.navOffice', group: 'services', pages: ['activities-office'], feature: 'activities', show: (can, me) => Boolean(me.activities && (me.activities.checkin || me.activities.office)) },
  { id: 'internships', href: '/internships', icon: 'book', label: 'internships.nav', group: 'services', pages: ['internships'], feature: 'internships', show: (can, me) => Boolean(me.internships && me.internships.own) },
  { id: 'internships-office', href: '/internships-office', icon: 'check-square', label: 'internships.navOffice', group: 'services', pages: ['internships-office'], feature: 'internships', show: (can, me) => Boolean(me.internships && (me.internships.office || me.internships.supervising)) },
  { id: 'bookings', href: '/bookings', icon: 'building', label: 'bookings.nav', group: 'services', pages: ['bookings'], feature: 'bookings', show: (can, me) => Boolean(me.bookings && me.bookings.book) },
  { id: 'bookings-office', href: '/bookings-office', icon: 'calendar', label: 'bookings.navOffice', group: 'services', pages: ['bookings-office'], feature: 'bookings', show: (can, me) => Boolean(me.bookings && me.bookings.managing) },
  { id: 'issues', href: '/issues', icon: 'alert', label: 'issues.nav', group: 'services', pages: ['issues'], feature: 'issues', show: (can, me) => Boolean(me.issues && me.issues.report) },
  { id: 'issues-office', href: '/issues-office', icon: 'clipboard', label: 'issues.navOffice', group: 'services', pages: ['issues-office'], feature: 'issues', show: (can, me) => Boolean(me.issues && (me.issues.handling || me.issues.office)) },
  { id: 'assistance', href: '/assistance', icon: 'user', label: 'assist.nav', group: 'services', pages: ['assistance'], feature: 'assistance', show: (can, me) => Boolean(me.assist && (me.assist.own || me.assist.office || me.assist.teacher)) },
  { id: 'feedback', href: '/feedback-send', icon: 'message', label: 'feedback.nav', group: 'services', pages: ['feedback'], feature: 'feedback', show: (can, me) => Boolean(me.feedback && me.feedback.send) },
  { id: 'feedback-office', href: '/feedback-office', icon: 'clipboard', label: 'feedback.navOffice', group: 'services', pages: ['feedback-office'], feature: 'feedback', show: (can, me) => Boolean(me.feedback && me.feedback.office) },
  { id: 'site', href: '/site', icon: 'grid', label: 'nav.site', group: 'services', pages: ['site'], feature: 'website', show: (can) => can('admin.settings') && (can('site.edit') || can('faculty.site')) },
  { id: 'faculty-site', href: '/site', icon: 'grid', label: 'nav.site', group: 'services', pages: ['site'], feature: 'facultySites', show: (can, me) => can('faculty.site') && Boolean(me.siteOn) },
  { id: 'admin-users', href: '/console#users', icon: 'users', label: 'nav.users', group: 'manage', pages: ['admin'], hash: '#users', show: (can) => can('admin.settings') },

  { id: 'dashboard', href: '/dashboard', icon: 'chart', label: 'dashboard.nav', short: 'nav.bar.dashboard', group: 'manage', pages: ['dashboard'], feature: 'execDashboard', show: (can, me) => Boolean(me.dashboard && (me.dashboard.view || me.dashboard.settings)) },
  { id: 'data-quality', href: '/data-quality', icon: 'check-square', label: 'quality.nav', group: 'manage', pages: ['data-quality'], feature: 'dataQuality', show: (can, me) => Boolean(me.quality && me.quality.view) },
  { id: 'system-health', href: '/system-health', icon: 'chart', label: 'health.nav', group: 'manage', pages: ['system-health'], feature: 'systemHealth', show: (can, me) => Boolean(me.health && me.health.view) },
  { id: 'access-log', href: '/access-log', icon: 'eye', label: 'accesslog.nav', group: 'manage', pages: ['access-log'], feature: 'accessLog', show: (can, me) => Boolean(me.accessLog && me.accessLog.audit) },
  { id: 'stats-export', href: '/stats-export', icon: 'download', label: 'stats.nav', group: 'manage', pages: ['stats-export'], feature: 'statsExport', show: (can, me) => Boolean(me.stats && (me.stats.export || me.stats.manage)) },
  { id: 'privacy-office', href: '/privacy-office', icon: 'shield', label: 'privacy.navOffice', group: 'manage', pages: ['privacy-office'], feature: ['privacy', 'retention'], show: (can, me) => Boolean((me.privacy && me.privacy.office) || (me.retention && me.retention.office)) },
  { id: 'integrations', href: '/integrations', icon: 'settings', label: 'integrations.nav', group: 'manage', pages: ['integrations'], feature: 'integrations', show: (can, me) => Boolean(me.integrations && me.integrations.manage) },
  { id: 'backups', href: '/backups', icon: 'history', label: 'backups.nav', group: 'manage', pages: ['backups'], feature: 'backups', show: (can, me) => Boolean(me.backups && me.backups.manage) },

  { id: 'profile', href: '/profile', icon: 'user', label: 'nav.profile', group: 'account', pages: ['profile'], hash: '' },
  { id: 'calendar-links', href: '/calendar-links', icon: 'calendar', label: 'calendar.nav', group: 'account', pages: ['calendar-links'], feature: 'calendarFeeds', show: (can, me) => Boolean(me.calendarFeeds && me.calendarFeeds.use) },
  { id: 'password', href: '/profile#password-panel', icon: 'shield', label: 'menu.password', group: 'account', pages: ['profile'], hash: '#password-panel', show: (can, me) => me.canChangePassword === true },
  { id: 'signout', href: '/login', action: 'signout', icon: 'logout', label: 'profile.signOut', group: 'account', last: true, show: (can, me) => Boolean(me.user) },
  { id: 'admissions-office', href: '/admissions-office', icon: 'clipboard', label: 'admissions.office.nav', group: 'study', pages: ['admissions-office'], feature: 'admissions', show: (can, me) => Boolean(me.admissions && me.admissions.office) || [me.admissionsReview, me.admissionsEnrol].some((s) => Boolean(s) && Object.values(s).some((v) => v === true)) },
];

export function addMenuItem(item, { before } = {}) {
  if (MENU_ITEMS.some((x) => x.id === item.id)) return;
  const at = before ? MENU_ITEMS.findIndex((x) => x.id === before) : -1;
  if (at < 0) MENU_ITEMS.push(item);
  else MENU_ITEMS.splice(at, 0, item);
}

export function menuFor(me, { featureOn = () => true, inApp = false, opensInApp = () => true, extra = [] } = {}) {
  const perms = new Set((me && me.permissions) || []);
  const can = (p) => perms.has(p);
  const self = me || {};
  const staff = can('staff.requests') || can('staff.content');
  const kind = can('admin.settings') ? 'admin' : staff ? 'staff' : can('sign.requests') ? 'teacher' : 'student';
  const seen = new Set();
  const usable = (item) => {
    const key = item.action || `${item.href}|${item.hash === undefined ? '' : item.hash}|${item.label}`;
    if (seen.has(item.id) || seen.has(key)) return false;
    if (item.show && !item.show(can, self)) return false;
    if (item.feature && !featureOn(item.feature)) return false;
    if (inApp && item.href && !item.action && !opensInApp(item.href)) return false;
    seen.add(item.id);
    seen.add(key);
    return true;
  };
  const everything = [...MENU_ITEMS, ...extra];
  const groups = [];
  for (const group of MENU_GROUPS) {
    const own = everything.filter((item) => item.group === group.id && usable(item));
    const items = [...own.filter((x) => !x.last), ...own.filter((x) => x.last)];
    if (items.length) groups.push({ id: group.id, label: group.label, icon: group.icon, items });
  }
  return { kind, items: groups.flatMap((g) => g.items), groups };
}
