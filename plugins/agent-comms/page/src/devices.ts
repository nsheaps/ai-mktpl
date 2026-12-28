// Which microphone and which loudspeaker. The names stay in the page: they can hold the
// name of a person, so neither the Mac nor the copy of the debug window gets them, only the kind.
//
// What Chrome does on Android (its source, media/audio/android/audio_manager_android.cc, December
// 2026): it lists "Speakerphone", "Wired headset", "Headset earpiece", "Bluetooth headset" and "USB
// audio" as microphones, and one standard output. The microphone that is opened decides where the
// sound of the call goes. So there the choice of the microphone is the choice of the headset.

export type Chosen = { microphone?: string; speaker?: string };
type Device = Pick<MediaDeviceInfo, "kind" | "deviceId" | "label">;

const HEADSET =
  /blue ?tooth|head ?(set|phone)|ear ?(bud|phone|pod)|air ?pod|hands.?free|^usb audio/i;
/** The one a phone is held to the ear with, although its name has "headset" in it. */
const OWN_EARPIECE = /ear ?piece/i;

/** Chrome's own names on Android. Any other can hold the name of a person. */
const KINDS: Record<string, string> = {
  Default: "default",
  Speakerphone: "speaker",
  "Headset earpiece": "earpiece",
  "Wired headset": "wired",
  "Bluetooth headset": "bluetooth",
  "USB audio": "usb",
};
export const kindOf = (name: string) =>
  name ? (Object.hasOwn(KINDS, name) ? KINDS[name]! : "other") : "unknown";

/** Also in the browser's desktop mode, which makes the page wide. */
export const isPhone = () => matchMedia("(pointer: coarse)").matches;

/** Real ones only: "default" and "communications" stand for one of the others. */
export const named = <T extends Device>(devices: T[], kind: MediaDeviceKind): T[] =>
  devices.filter(
    (one) =>
      one.kind === kind && one.label && !["", "default", "communications"].includes(one.deviceId),
  );

/** The user's choice if it is there. On a phone else a headset. Nothing means the standard one. */
export function wantedMicrophone(
  devices: Device[],
  chosen: string | undefined,
  phone: boolean,
): string | undefined {
  const all = named(devices, "audioinput");
  if (chosen && all.some((one) => one.deviceId === chosen)) return chosen;
  if (!phone) return undefined;
  return all.find(({ label }) => HEADSET.test(label) && !OWN_EARPIECE.test(label))?.deviceId;
}
