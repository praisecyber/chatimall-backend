import { LinkedDevice, User } from './models.js';
import { disconnectLinkedDevice } from './realtime.js';

/** How many devices an account may keep signed in in total. */
export const DEVICE_LIMIT = 5;

/**
 * How many sessions of each kind may be active at the same time: two computers (web and the
 * desktop app) and one phone.
 */
const SESSION_LIMITS = { phone: 1, computer: 2 };

/** Android is a phone; web and the desktop app are both "computers". */
export const sessionKind = (platform) => (platform === 'android' ? 'phone' : 'computer');

/**
 * Signs an account in on this device. Every sign-in — phone code, email code or QR link — becomes a
 * device entry, so an account keeps one list of devices, one device cap and one concurrency rule
 * instead of a separate primary session that a second sign-in silently replaced.
 *
 * Whatever this pushes out (one too many sessions of its kind, or the oldest device once the
 * account already holds five) is disconnected right away, so that app is signed out on its next
 * request rather than continuing to act as a live session.
 */
export async function openDeviceSession(userId, { platform = 'web', name = '' } = {}) {
  const kind = sessionKind(platform);
  const devices = await LinkedDevice.find({ user: userId }).sort({ lastSeenAt: 1, createdAt: 1 }).lean();

  const sameKind = devices.filter((device) => sessionKind(device.platform) === kind);
  const evictedIds = new Set(
    sameKind.slice(0, Math.max(0, sameKind.length - (SESSION_LIMITS[kind] - 1))).map((device) => String(device._id))
  );
  const keep = devices.filter((device) => !evictedIds.has(String(device._id)));
  for (const device of keep.slice(0, Math.max(0, keep.length - (DEVICE_LIMIT - 1)))) {
    evictedIds.add(String(device._id));
  }

  if (evictedIds.size) {
    const ids = [...evictedIds];
    await LinkedDevice.deleteMany({ _id: { $in: ids }, user: userId });
    await User.updateOne({ _id: userId }, { $pull: { linkedDeviceIds: { $in: ids } } });
    for (const id of ids) disconnectLinkedDevice(id);
  }

  const fallback = platform === 'android' ? 'Android device' : 'Web browser';
  const device = await LinkedDevice.create({
    user: userId,
    name: String(name).trim().slice(0, 80) || fallback,
    platform: platform === 'android' ? 'android' : 'web',
  });
  await User.updateOne({ _id: userId }, { $addToSet: { linkedDeviceIds: device._id } });
  return { id: String(device._id), name: device.name, kind };
}
