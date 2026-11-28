const MEMBER_ROLES = Object.freeze(['admin', 'reader']);
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;

export function validateMemberInput({ username = '', role = '', password = '', userId } = {}, { isCreate = userId == null, credentialConfigured = false } = {}) {
  const normalizedUsername = String(username).trim();
  if (!USERNAME_PATTERN.test(normalizedUsername)) {
    throw new Error('نام کاربری باید ۳ تا ۳۲ نویسه و شامل حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد.');
  }
  if (!MEMBER_ROLES.includes(role)) throw new Error('نقش انتخاب‌شده معتبر نیست.');
  if (userId !== undefined && (typeof userId !== 'string' || !userId.trim() || userId.length > 255)) {
    throw new Error('شناسه عضو معتبر نیست.');
  }
  if (password !== '' && (typeof password !== 'string' || password.length < 12 || password.length > 1024)) {
    throw new Error('رمز عبور باید بین ۱۲ تا ۱۰۲۴ نویسه باشد.');
  }
  if ((isCreate || !credentialConfigured) && (typeof password !== 'string' || password.length < 12 || password.length > 1024)) {
    throw new Error('برای این عضو واردکردن رمز عبور ۱۲ تا ۱۰۲۴ نویسه‌ای الزامی است.');
  }
  const payload = { username: normalizedUsername, role };
  if (userId !== undefined) payload.userId = userId;
  if (password !== '') payload.password = password;
  return payload;
}

export function memberRoleLabel(role) {
  return role === 'admin' ? 'مدیر' : role === 'reader' ? 'مشاهده‌گر' : 'نامشخص';
}

/** Only the six public member fields are returned; credential secrets are discarded. */
export function getMemberDisplay(member = {}) {
  return {
    userId: typeof member.userId === 'string' ? member.userId : '',
    username: typeof member.username === 'string' ? member.username : '',
    role: memberRoleLabel(member.role),
    credentialConfigured: member.credentialConfigured === true,
    createdAt: typeof member.createdAt === 'string' ? member.createdAt : '',
    updatedAt: typeof member.updatedAt === 'string' ? member.updatedAt : '',
  };
}

export function createOrganizationMembersApi(request) {
  if (typeof request !== 'function') throw new TypeError('A request function is required.');
  return Object.freeze({
    list: () => request('/owner/members'),
    save: (input, options) => request('/owner/members', {
      method: 'POST',
      body: JSON.stringify(validateMemberInput(input, options)),
    }),
    revoke: (userId) => {
      const id = String(userId ?? '').trim();
      if (!id || id.length > 255) throw new Error('شناسه عضو معتبر نیست.');
      return request(`/owner/members/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  });
}
