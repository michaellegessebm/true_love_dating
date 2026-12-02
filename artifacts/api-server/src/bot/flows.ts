import { InlineKeyboard, InputFile, Keyboard, type Context } from "grammy";
import { logger } from "../lib/logger";
import { notifyAdminOfPhoneShare, notifyAdminOfVerification } from "./admin";
import {
  activeRelay,
  createReport,
  endRelay,
  ensureUser,
  findNextCandidate,
  getIncomingLikes,
  getBotSetting,
  getMatches,
  getUser,
  hideProfile,
  extendVip,
  isVip,
  markViewed,
  recordRelayMessage,
  relayMessageCountLastHour,
  saveLike,
  setFlow,
  setAgeRange,
  setLocationRadius,
  setPaused,
  setPhotos,
  setPhoneSharing,
  setUserLanguage,
  setPreference,
  setShareUsername,
  submitVerification,
  startRelay,
  updateProfileField,
  type DatingUser,
  type FlowState,
  type Gender,
} from "./store";
import { t, telegramLanguage, type Language, type TranslationKey } from "./i18n";

const GENDERS: Gender[] = ["woman", "man", "nonbinary"];
const RELAY_HOURLY_LIMIT = 60;
const VERIFICATION_UPLOAD_TTL_MS = 30 * 60 * 1000;
const verificationUploads = new Map<string, {
  selfieFileId: string;
  selfieMessageId: number;
  expiresAt: number;
  timeout: ReturnType<typeof setTimeout>;
}>();

function clearVerificationUpload(userId: number | string) {
  const key = String(userId);
  const upload = verificationUploads.get(key);
  if (upload) clearTimeout(upload.timeout);
  verificationUploads.delete(key);
  return upload;
}

async function tryDeleteVerificationMessage(ctx: Context, chatId: number | string, messageId: number) {
  try {
    await ctx.api.deleteMessage(chatId, messageId);
  } catch {
    // Telegram may not allow deleting an older user-submitted message.
  }
}

function verifiedBadge(user: DatingUser, language: Language) {
  return user.verification_status === "approved"
    ? `\n${t(language, "verification.badge")}`
    : "";
}

export function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const WELCOME_IMAGE = new URL("../assets/welcome.png", import.meta.url);

export function mainKeyboard(language: Language = "en") {
  return new Keyboard()
    .text(t(language, "menu.find")).text(t(language, "menu.profile")).row()
    .text(t(language, "menu.matches")).text(t(language, "menu.likes")).row()
    .text(t(language, "menu.vip")).row()
    .text(t(language, "menu.language")).resized();
}

export async function showHome(
  ctx: Context,
  key: TranslationKey = "home.choose",
  values: Record<string, string | number> = {},
) {
  const user = ctx.from ? await getUser(ctx.from.id) : null;
  const language = user?.language ?? "en";
  await ctx.reply(t(language, key, values), { reply_markup: mainKeyboard(language) });
}

function genderLabel(gender: Gender, language: Language = "en") {
  return t(language, gender === "woman" ? "gender.woman" : gender === "man" ? "gender.man" : "gender.nonbinary");
}

function cityLabel(city: string | null, language: Language) {
  if (!city) return t(language, "status.notSet");
  return city === "Shared location" ? t(language, "location.shared") : city;
}

function preferenceKeyboard(prefix: "o:pref" | "p:pref", language: Language, defaultLabel?: string) {
  const keyboard = new InlineKeyboard()
    .text(t(language, "gender.woman"), `${prefix}:woman`).text(t(language, "gender.man"), `${prefix}:man`).row()
    .text(t(language, "gender.nonbinary"), `${prefix}:nonbinary`).text(t(language, "gender.everyone"), `${prefix}:any`);
  if (defaultLabel) keyboard.row().text(t(language, "preference.default", { preference: defaultLabel }), `${prefix}:default`);
  return keyboard;
}

function defaultPreferences(gender: Gender | null): Gender[] {
  if (gender === "woman") return ["man"];
  if (gender === "man") return ["woman"];
  return GENDERS;
}

function defaultPreferenceLabel(gender: Gender | null, language: Language = "en") {
  return t(language, gender === "woman" ? "gender.man" : gender === "man" ? "gender.woman" : "gender.everyone");
}

function languageKeyboard() {
  return new InlineKeyboard()
    .text(t("en", "language.button.en"), "lang:set:en")
    .text(t("am", "language.button.am"), "lang:set:am");
}

async function promptAdultConfirmation(ctx: Context, language: Language) {
  await ctx.reply(t(language, "adult.confirm"), {
    reply_markup: new InlineKeyboard()
      .text(t(language, "adult.yes"), "o:adult:yes")
      .text(t(language, "adult.no"), "o:adult:no"),
  });
}

export async function showLanguagePicker(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username, telegramLanguage(ctx.from.language_code));
  const user = await getUser(ctx.from.id);
  if (user && !user.adult_confirmed && !user.flow_state && !user.is_complete) {
    await setFlow(ctx.from.id, { step: "o:language" });
    await ctx.replyWithPhoto(new InputFile(WELCOME_IMAGE), {
      caption: t(user.language, "welcome.caption"),
      reply_markup: languageKeyboard(),
    });
    return;
  }
  await ctx.reply(t(user?.language ?? "en", "language.choose"), { reply_markup: languageKeyboard() });
}

export async function beginStart(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username, telegramLanguage(ctx.from.language_code));
  const user = await getUser(ctx.from.id);
  if (!user) throw new Error("Unable to load user after registration");
  if (user.is_complete) {
    await showHome(ctx, "home.welcomeBack", { name: user.display_name ?? (user.language === "am" ? "ወዳጃችን" : "there") });
    return;
  }
  if (!user.adult_confirmed && !user.flow_state) {
    await setFlow(ctx.from.id, { step: "o:language" });
    await ctx.replyWithPhoto(new InputFile(WELCOME_IMAGE), {
      caption: t(user.language, "welcome.caption"),
      reply_markup: languageKeyboard(),
    });
    return;
  }
  if (!user.adult_confirmed && user.flow_state?.step === "o:language") {
    await ctx.reply(t(user.language, "language.choose"), { reply_markup: languageKeyboard() });
    return;
  }
  if (user.adult_confirmed) {
    if (!user.flow_state) await setFlow(ctx.from.id, { step: "o:name" });
    await promptCurrentOnboarding(ctx, user.flow_state ?? { step: "o:name" });
    return;
  }
  await setFlow(ctx.from.id, { step: "o:adult" });
  await promptAdultConfirmation(ctx, user.language);
}

export async function beginProfile(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username, telegramLanguage(ctx.from.language_code));
  const user = await getUser(ctx.from.id);
  if (!user) return;
  if (!user.adult_confirmed) {
    await beginStart(ctx);
    return;
  }
  if (!user.is_complete) {
    if (!user.flow_state) await setFlow(ctx.from.id, { step: "o:name" });
    await promptCurrentOnboarding(ctx, user.flow_state ?? { step: "o:name" });
    return;
  }
  await sendProfileMenu(ctx, user);
}

export async function requestVerification(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  const language = user?.language ?? "en";
  if (ctx.chat?.type !== "private") {
    await ctx.reply(t(language, "verification.privateOnly"));
    return;
  }
  if (!user?.is_complete) {
    await ctx.reply(t(language, "verification.profileRequired"));
    return;
  }
  const adminId = process.env.ADMIN_CHAT_ID;
  if (!adminId || !/^\d{1,20}$/.test(adminId)) {
    await ctx.reply(t(language, "verification.adminUnavailable"));
    return;
  }
  if (user.verification_status === "approved") {
    await ctx.reply(t(language, "verification.alreadyApproved"));
    return;
  }
  if (user.verification_status === "pending") {
    await ctx.reply(t(language, "verification.pending"));
    return;
  }
  if (user.flow_state?.step === "verification:id") {
    const upload = verificationUploads.get(String(ctx.from.id));
    if (upload && upload.expiresAt > Date.now()) {
      await ctx.reply(t(language, "verification.idPrompt"));
      return;
    }
    clearVerificationUpload(ctx.from.id);
    const selfieMessageId = upload?.selfieMessageId ?? user.flow_state.verificationSelfieMessageId;
    if (selfieMessageId) await tryDeleteVerificationMessage(ctx, ctx.from.id, selfieMessageId);
    await setFlow(ctx.from.id, null);
    await ctx.reply(t(language, "verification.expired"));
  }
  if (user.flow_state?.step === "verification:selfie") {
    await ctx.reply(t(language, "verification.selfiePrompt"));
    return;
  }
  await ctx.reply(t(language, "verification.beginPrompt"), {
    reply_markup: new InlineKeyboard()
      .text(t(language, "verification.beginButton"), "verify:start")
      .text(t(language, "verification.cancelButton"), "verify:cancel"),
  });
}

async function startVerificationUpload(ctx: Context, user: DatingUser) {
  if (user.verification_status === "approved") {
    await ctx.reply(t(user.language, "verification.alreadyApproved"));
    return;
  }
  if (user.verification_status === "pending") {
    await ctx.reply(t(user.language, "verification.pending"));
    return;
  }
  const oldUpload = clearVerificationUpload(user.telegram_id);
  const selfieMessageId = oldUpload?.selfieMessageId
    ?? (user.flow_state?.step === "verification:id" ? user.flow_state.verificationSelfieMessageId : undefined);
  if (selfieMessageId) await tryDeleteVerificationMessage(ctx, user.telegram_id, selfieMessageId);
  await setFlow(user.telegram_id, { step: "verification:selfie" });
  await ctx.reply(t(user.language, "verification.selfiePrompt"));
}

async function promptCurrentOnboarding(ctx: Context, state: FlowState) {
  const language = ctx.from ? (await getUser(ctx.from.id))?.language ?? "en" : "en";
  const prompts: Record<string, string> = {
    "o:name": t(language, "onboarding.name"),
    "o:age": t(language, "onboarding.age"),
    "o:gender": t(language, "onboarding.gender"),
    "o:preference": t(language, "onboarding.preference"),
    "o:city": t(language, "onboarding.location"),
    "o:bio": t(language, "onboarding.bio"),
  };
  if (state.step === "o:adult") {
    await promptAdultConfirmation(ctx, language);
  } else if (state.step === "o:gender") {
    await ctx.reply(prompts[state.step]!, {
      reply_markup: new InlineKeyboard()
        .text(t(language, "gender.woman"), "o:gender:woman").text(t(language, "gender.man"), "o:gender:man").row()
        .text(t(language, "gender.nonbinary"), "o:gender:nonbinary"),
    });
  } else if (state.step === "o:preference") {
    const user = ctx.from ? await getUser(ctx.from.id) : null;
    await ctx.reply(
      t(language, "onboarding.preferenceDefault", { preference: defaultPreferenceLabel(user?.gender ?? null, language) }),
      { reply_markup: preferenceKeyboard("o:pref", language, defaultPreferenceLabel(user?.gender ?? null, language)) },
    );
  } else if (state.step === "o:city") {
    await ctx.reply(prompts[state.step]!, {
      reply_markup: new Keyboard()
        .requestLocation(t(language, "location.share"))
        .text(t(language, "location.enter"))
        .resized()
        .oneTime(),
    });
  } else if (state.step === "o:photos") {
    await promptPhotos(ctx, state.photos ?? [], "o");
  } else if (prompts[state.step]) {
    await ctx.reply(prompts[state.step]!);
  }
}

async function promptPhotos(ctx: Context, photos: string[], prefix: "o" | "p") {
  const language = ctx.from ? (await getUser(ctx.from.id))?.language ?? "en" : "en";
  const action = prefix === "o" ? "o:photos:done" : "p:photos:done";
  const note = photos.length === 0
    ? t(language, "photos.prompt")
    : t(language, "photos.added", { count: photos.length });
  await ctx.reply(note, {
    reply_markup: new InlineKeyboard().text(t(language, "photos.done"), action),
  });
}

function profileKeyboard(user: DatingUser) {
  const language = user.language;
  const handle = user.username && user.share_username ? t(language, "status.active") : t(language, "profile.phone.off");
  return new InlineKeyboard()
    .text(t(language, "profile.button.name"), "p:edit:name").text(t(language, "profile.button.age"), "p:edit:age").row()
    .text(t(language, "profile.button.gender"), "p:edit:gender").text(t(language, "profile.button.preference"), "p:edit:preference").row()
    .text(t(language, "profile.button.city"), "p:edit:city").text(t(language, "profile.button.bio"), "p:edit:bio").row()
    .text(t(language, "profile.button.photos"), "p:edit:photos").text(t(language, "profile.button.ageRange"), "p:edit:age_range").row()
    .text(t(language, "profile.button.radius", { radius: user.max_distance_km }), "p:edit:radius").row()
    .text(t(language, "profile.button.shareUsername", { status: handle }), "p:share").row()
    .text(t(language, "profile.button.sharePhone", { status: user.share_phone ? t(language, "status.active") : t(language, "profile.phone.off") }), "p:phone").row()
    .text(t(language, "profile.button.verification"), "verify:begin").row()
    .text(t(language, user.is_paused ? "profile.button.resume" : "profile.button.pause"), "p:pause");
}

async function sendProfileMenu(ctx: Context, user: DatingUser) {
  const language = user.language;
  const interest = user.interested_in.map((gender) => genderLabel(gender, language)).join(", ") || t(language, "status.notSet");
  const caption = [
    `<b>${escapeHtml(user.display_name ?? t(language, "profile.defaultName"))}</b>, ${user.age ?? "—"}`,
    t(language, "profile.gender", { gender: user.gender ? genderLabel(user.gender, language) : t(language, "status.notSet") }),
    t(language, "profile.interested", { interest: escapeHtml(interest) }),
    t(language, "profile.ageFilter", { min: user.preferred_min_age, max: user.preferred_max_age }),
    t(language, "profile.radius", { radius: user.max_distance_km }),
    t(language, "profile.city", { city: escapeHtml(cityLabel(user.city, language)) }),
    t(language, "profile.bio", { bio: escapeHtml(user.bio || t(language, "status.notSet")) }),
    t(language, "profile.phone", { status: t(language, user.share_phone ? "profile.phone.on" : "profile.phone.off") }),
    t(language, "profile.discovery", { status: t(language, user.is_paused ? "status.paused" : "status.active") }),
    t(language, "profile.verification", { status: t(language, `verification.status.${user.verification_status}`) }),
  ].join("\n");
  await ctx.reply(caption, {
    parse_mode: "HTML",
    reply_markup: profileKeyboard(user),
  });
}

function choiceKeyboard(prefix: string, language: Language) {
  return new InlineKeyboard()
    .text(t(language, "gender.woman"), `${prefix}:woman`).text(t(language, "gender.man"), `${prefix}:man`).row()
    .text(t(language, "gender.nonbinary"), `${prefix}:nonbinary`);
}

export async function handleCallback(ctx: Context) {
  if (!ctx.from || !ctx.callbackQuery || !("data" in ctx.callbackQuery) || typeof ctx.callbackQuery.data !== "string") return;
  const data = ctx.callbackQuery.data;
  await ctx.answerCallbackQuery();
  const userId = ctx.from.id;
  const user = await getUser(userId);
  if (!user) return;

  if (data.startsWith("lang:set:")) {
    const language = data.split(":")[2] as Language;
    if (language !== "en" && language !== "am") return;
    await setUserLanguage(userId, language);
    const updated = await getUser(userId);
    if (!updated) return;
    if (!updated.adult_confirmed) {
      await setFlow(userId, { step: "o:adult" });
      await promptAdultConfirmation(ctx, language);
    } else if (!updated.is_complete) {
      await promptCurrentOnboarding(ctx, updated.flow_state ?? { step: "o:name" });
    } else {
      await showHome(ctx, "language.changed");
    }
    return;
  }

  if (data === "verify:begin") {
    await requestVerification(ctx);
    return;
  }
  if (data === "verify:start") {
    await startVerificationUpload(ctx, user);
    return;
  }
  if (data === "verify:cancel") {
    if (user.flow_state?.step.startsWith("verification:")) {
      const upload = clearVerificationUpload(userId);
      if (upload) await tryDeleteVerificationMessage(ctx, userId, upload.selfieMessageId);
      else if (user.flow_state.verificationSelfieMessageId) {
        await tryDeleteVerificationMessage(ctx, userId, user.flow_state.verificationSelfieMessageId);
      }
      await setFlow(userId, null);
    }
    await ctx.reply(t(user.language, "verification.cancelled"));
    return;
  }

  if (data === "o:adult:yes") {
    if (user.flow_state?.step !== "o:adult" || user.adult_confirmed) return;
    await updateProfileField(userId, "adult_confirmed", true);
    await setFlow(userId, { step: "o:name" });
    await ctx.reply(t(user.language, "onboarding.name"));
    return;
  }
  if (data === "o:adult:no") {
    if (user.flow_state?.step !== "o:adult") return;
    await setFlow(userId, null);
    await ctx.reply(t(user.language, "adult.denied"));
    return;
  }

  if (data.startsWith("o:gender:")) {
    if (user.flow_state?.step !== "o:gender") return;
    const gender = data.split(":")[2] as Gender;
    if (!GENDERS.includes(gender)) return;
    await updateProfileField(userId, "gender", gender);
    await setPreference(userId, defaultPreferences(gender));
    await setFlow(userId, { step: "o:preference" });
    await ctx.reply(
      t(user.language, "onboarding.preferenceDefault", { preference: defaultPreferenceLabel(gender, user.language) }),
      { reply_markup: preferenceKeyboard("o:pref", user.language, defaultPreferenceLabel(gender, user.language)) },
    );
    return;
  }
  if (data.startsWith("o:pref:")) {
    if (user.flow_state?.step !== "o:preference") return;
    const selection = data.split(":")[2];
    const prefs = selection === "default"
      ? defaultPreferences(user.gender)
      : selection === "any" ? GENDERS : [selection as Gender];
    if (prefs.some((value) => !GENDERS.includes(value))) return;
    await setPreference(userId, prefs);
    await setFlow(userId, { step: "o:city" });
    await ctx.reply(t(user.language, "onboarding.location"), {
      reply_markup: new Keyboard().requestLocation(t(user.language, "location.share")).text(t(user.language, "location.enter")).resized().oneTime(),
    });
    return;
  }
  if (data.startsWith("o:photos:done") || data.startsWith("p:photos:done")) {
    const state = user.flow_state;
    if (!state || state.step !== (data.startsWith("o:") ? "o:photos" : "p:photos")) return;
    const photos = state.photos ?? [];
    if (photos.length < 1) {
      await ctx.reply(t(user.language, "photos.empty"));
      return;
    }
    await setPhotos(userId, photos);
    if (state.step === "o:photos") {
      await updateProfileField(userId, "is_complete", true);
      await setFlow(userId, null);
      await showHome(ctx, "profile.complete");
    } else {
      await setFlow(userId, null);
      const updated = await getUser(userId);
      if (updated) await sendProfileMenu(ctx, updated);
    }
    return;
  }

  if (data.startsWith("p:edit:")) {
    const field = data.slice("p:edit:".length);
    if (field === "gender") {
      await ctx.reply(t(user.language, "gender.choose"), { reply_markup: choiceKeyboard("p:gender", user.language) });
      return;
    }
    if (field === "preference") {
      await ctx.reply(t(user.language, "preference.choose"), {
        reply_markup: preferenceKeyboard("p:pref", user.language, defaultPreferenceLabel(user.gender, user.language)),
      });
      return;
    }
    if (field === "age_range") {
      await setFlow(userId, { step: "p:age_min" });
      await ctx.reply(t(user.language, "ageRange.minPrompt"));
      return;
    }
    if (field === "radius") {
      await ctx.reply(t(user.language, "radius.choose"), {
        reply_markup: new InlineKeyboard()
          .text("25 km", "p:radius:25").text("50 km", "p:radius:50").row()
          .text("100 km", "p:radius:100").text("250 km", "p:radius:250"),
      });
      return;
    }
    const prompts: Record<string, string> = {
      name: t(user.language, "profile.edit.name"),
      age: t(user.language, "profile.edit.age"),
      city: t(user.language, "profile.edit.city"),
      bio: t(user.language, "profile.edit.bio"),
      photos: t(user.language, "profile.edit.photos"),
    };
    if (!prompts[field]) return;
    const stateStep = `p:${field}`;
    await setFlow(userId, field === "photos" ? { step: stateStep, photos: [] } : { step: stateStep });
    if (field === "city") {
      await ctx.reply(prompts[field]!, {
        reply_markup: new Keyboard().requestLocation(t(user.language, "location.share")).text(t(user.language, "location.enter")).resized().oneTime(),
      });
    } else if (field === "photos") {
      await promptPhotos(ctx, [], "p");
    } else {
      await ctx.reply(prompts[field]!);
    }
    return;
  }
  if (data.startsWith("p:gender:")) {
    const gender = data.split(":")[2] as Gender;
    if (!GENDERS.includes(gender)) return;
    await updateProfileField(userId, "gender", gender);
    const updated = await getUser(userId);
    if (updated) await sendProfileMenu(ctx, updated);
    return;
  }
  if (data.startsWith("p:pref:")) {
    const selection = data.split(":")[2];
    const prefs = selection === "default"
      ? defaultPreferences(user.gender)
      : selection === "any" ? GENDERS : [selection as Gender];
    if (prefs.some((value) => !GENDERS.includes(value))) return;
    await setPreference(userId, prefs);
    const updated = await getUser(userId);
    if (updated) await sendProfileMenu(ctx, updated);
    return;
  }
  if (data.startsWith("p:radius:")) {
    const value = data.split(":")[2];
    const radius = Number(value);
    if (!Number.isInteger(radius) || ![25, 50, 100, 250].includes(radius)) return;
    await setLocationRadius(userId, radius);
    const updated = await getUser(userId);
    if (updated) await sendProfileMenu(ctx, updated);
    return;
  }
  if (data === "p:phone") {
    if (user.share_phone) {
      await setPhoneSharing(userId, null);
      await setFlow(userId, null);
      const updated = await getUser(userId);
      if (updated) await sendProfileMenu(ctx, updated);
    } else {
      await setFlow(userId, { step: "p:phone" });
      await ctx.reply(
        t(user.language, "phone.prompt"),
        {
          reply_markup: new Keyboard()
            .requestContact(t(user.language, "phone.shareButton"))
            .text(t(user.language, "phone.cancel"))
            .resized()
            .oneTime(),
        },
      );
    }
    return;
  }
  if (data === "p:pause") {
    await setPaused(userId, !user.is_paused);
    const updated = await getUser(userId);
    if (updated) await sendProfileMenu(ctx, updated);
    return;
  }
  if (data === "p:share") {
    const canShare = Boolean(user.username);
    if (!canShare) {
      await ctx.reply(t(user.language, "username.setFirst"));
      return;
    }
    await setShareUsername(userId, !user.share_username);
    const updated = await getUser(userId);
    if (updated) await sendProfileMenu(ctx, updated);
    return;
  }

  if (data.startsWith("d:")) {
    await handleDiscoveryCallback(ctx, user, data);
    return;
  }
  if (data.startsWith("m:")) {
    await handleMatchReviewCallback(ctx, user, data);
    return;
  }
  if (data.startsWith("r:")) {
    await handleRelayCallback(ctx, user, data);
    return;
  }
  if (data.startsWith("v:")) {
    await handleVipLikeCallback(ctx, user, data);
    return;
  }
}

export async function handleMessageFlow(ctx: Context) {
  if (!ctx.from || !ctx.message) return false;
  const user = await getUser(ctx.from.id);
  const state = user?.flow_state;
  if (!user || !state) return false;
  const language = user.language;
  if (state.step.startsWith("verification:") && ctx.chat?.type !== "private") {
    if ("photo" in ctx.message) {
      try {
        await ctx.deleteMessage();
      } catch {
        // The bot may not have permission to delete messages in this group.
      }
    }
    await ctx.reply(t(language, "verification.privateOnly"));
    return true;
  }
  const text = "text" in ctx.message ? (ctx.message.text ?? "").trim() : "";
  const photo = "photo" in ctx.message ? ctx.message.photo?.at(-1)?.file_id : undefined;

  switch (state.step) {
    case "verification:selfie": {
      if (!photo) {
        await ctx.reply(t(language, "verification.selfiePrompt"));
        return true;
      }
      const key = String(ctx.from.id);
      const previous = clearVerificationUpload(ctx.from.id);
      if (previous) await tryDeleteVerificationMessage(ctx, ctx.from.id, previous.selfieMessageId);
      const timeout = setTimeout(() => {
        const expired = verificationUploads.get(key);
        if (expired) {
          void ctx.api.deleteMessage(key, expired.selfieMessageId).catch(() => {});
          verificationUploads.delete(key);
        }
      }, VERIFICATION_UPLOAD_TTL_MS);
      timeout.unref();
      verificationUploads.set(key, {
        selfieFileId: photo,
        selfieMessageId: ctx.message.message_id,
        expiresAt: Date.now() + VERIFICATION_UPLOAD_TTL_MS,
        timeout,
      });
      await setFlow(ctx.from.id, {
        step: "verification:id",
        verificationSelfieMessageId: ctx.message.message_id,
      });
      await ctx.reply(t(language, "verification.idPrompt"));
      return true;
    }
    case "verification:id": {
      if (!photo) {
        await ctx.reply(t(language, "verification.idRequired"));
        return true;
      }
      const upload = verificationUploads.get(String(ctx.from.id));
      if (!upload || upload.expiresAt <= Date.now()) {
        clearVerificationUpload(ctx.from.id);
        await setFlow(ctx.from.id, null);
        const selfieMessageId = upload?.selfieMessageId ?? state.verificationSelfieMessageId;
        if (selfieMessageId) await tryDeleteVerificationMessage(ctx, ctx.from.id, selfieMessageId);
        await tryDeleteVerificationMessage(ctx, ctx.from.id, ctx.message.message_id);
        await ctx.reply(t(language, "verification.expired"));
        return true;
      }
      const adminId = process.env.ADMIN_CHAT_ID;
      if (!adminId || !/^\d{1,20}$/.test(adminId)) {
        await ctx.reply(t(language, "verification.adminUnavailable"));
        return true;
      }
      const submitted = await submitVerification(
        ctx.from.id,
        upload.selfieFileId,
        photo,
        [upload.selfieMessageId, ctx.message.message_id],
      );
      clearVerificationUpload(ctx.from.id);
      if (!submitted) {
        await setFlow(ctx.from.id, null);
        await Promise.all([
          tryDeleteVerificationMessage(ctx, ctx.from.id, upload.selfieMessageId),
          tryDeleteVerificationMessage(ctx, ctx.from.id, ctx.message.message_id),
        ]);
        const current = await getUser(ctx.from.id);
        await ctx.reply(t(language, current?.verification_status === "pending" ? "verification.pending" : "verification.expired"));
        return true;
      }
      await ctx.reply(t(language, "verification.submitted"));
      try {
        await notifyAdminOfVerification(ctx, String(ctx.from.id));
  } catch {
    logger.error("Verification request saved but admin notification failed");
      }
      return true;
    }
    case "o:name":
    case "p:name": {
      if (text.length < 1 || text.length > 40) {
        await ctx.reply(t(language, "age.nameInvalid"));
        return true;
      }
      await updateProfileField(ctx.from.id, "display_name", text);
      if (state.step === "o:name") {
        await setFlow(ctx.from.id, { step: "o:age" });
        await ctx.reply(t(language, "onboarding.age"));
      } else {
        await setFlow(ctx.from.id, null);
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
      }
      return true;
    }
    case "o:age":
    case "p:age": {
      const age = Number(text);
      if (!Number.isInteger(age) || age < 18 || age > 120) {
        await ctx.reply(t(language, "age.invalid"));
        return true;
      }
      await updateProfileField(ctx.from.id, "age", age);
      if (state.step === "o:age") {
        await setFlow(ctx.from.id, { step: "o:gender" });
        await ctx.reply(t(language, "onboarding.gender"), {
          reply_markup: new InlineKeyboard()
            .text(t(language, "gender.woman"), "o:gender:woman").text(t(language, "gender.man"), "o:gender:man").row()
            .text(t(language, "gender.nonbinary"), "o:gender:nonbinary"),
        });
      } else {
        await setFlow(ctx.from.id, null);
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
      }
      return true;
    }
    case "p:age_min": {
      const minAge = Number(text);
      if (!Number.isInteger(minAge) || minAge < 18 || minAge > 120) {
        await ctx.reply(t(language, "ageRange.minInvalid"));
        return true;
      }
      await setFlow(ctx.from.id, { step: "p:age_max", minAge });
      await ctx.reply(t(language, "ageRange.maxPrompt", { min: minAge }));
      return true;
    }
    case "p:age_max": {
      const maxAge = Number(text);
      const minAge = state.minAge ?? 18;
      if (!Number.isInteger(maxAge) || maxAge < minAge || maxAge > 120) {
        await ctx.reply(t(language, "ageRange.maxInvalid", { min: minAge }));
        return true;
      }
      await setAgeRange(ctx.from.id, minAge, maxAge);
      await setFlow(ctx.from.id, null);
      const updated = await getUser(ctx.from.id);
      if (updated) await sendProfileMenu(ctx, updated);
      return true;
    }
    case "p:phone": {
      if (text.toLowerCase() === t(language, "phone.cancel").toLowerCase()) {
        await setFlow(ctx.from.id, null);
        await ctx.reply(t(language, "phone.cancelled"), { reply_markup: { remove_keyboard: true } });
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
        return true;
      }
      const contact = "contact" in ctx.message ? ctx.message.contact : undefined;
      if (!contact?.phone_number || contact.user_id !== ctx.from.id) {
        await ctx.reply(t(language, "phone.invalid"));
        return true;
      }
      await setPhoneSharing(ctx.from.id, contact.phone_number);
      await setFlow(ctx.from.id, null);
      try {
        await notifyAdminOfPhoneShare(ctx, ctx.from.id);
      } catch (error) {
        logger.warn({ err: error, telegramId: ctx.from.id }, "Could not notify admin about a shared phone number");
      }
      await ctx.reply(t(language, "phone.enabled"), {
        reply_markup: { remove_keyboard: true },
      });
      const updated = await getUser(ctx.from.id);
      if (updated) await sendProfileMenu(ctx, updated);
      return true;
    }
    case "o:city":
    case "p:city": {
      if (text.toLowerCase() === t(language, "location.enter").toLowerCase()) {
        await ctx.reply(t(language, "location.enterPrompt"));
        return true;
      }
      if ("location" in ctx.message && ctx.message.location) {
        await updateProfileField(ctx.from.id, "latitude", ctx.message.location.latitude);
        await updateProfileField(ctx.from.id, "longitude", ctx.message.location.longitude);
        await updateProfileField(ctx.from.id, "city", "Shared location");
      } else if (text.length >= 2 && text.length <= 80) {
        await updateProfileField(ctx.from.id, "city", text);
        await updateProfileField(ctx.from.id, "latitude", null);
        await updateProfileField(ctx.from.id, "longitude", null);
      } else {
        await ctx.reply(t(language, "location.invalid"));
        return true;
      }
      if (state.step === "o:city") {
        await setFlow(ctx.from.id, { step: "o:bio" });
        await ctx.reply(t(language, "onboarding.bio"), { reply_markup: { remove_keyboard: true } });
      } else {
        await setFlow(ctx.from.id, null);
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
      }
      return true;
    }
    case "o:bio":
    case "p:bio": {
      if (text.length > 300 || !text) {
        await ctx.reply(t(language, "bio.invalid"));
        return true;
      }
      await updateProfileField(ctx.from.id, "bio", text);
      if (state.step === "o:bio") {
        await setFlow(ctx.from.id, { step: "o:photos", photos: [] });
        await promptPhotos(ctx, [], "o");
      } else {
        await setFlow(ctx.from.id, null);
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
      }
      return true;
    }
    case "o:photos":
    case "p:photos": {
      if (!photo) {
        await ctx.reply(t(language, "photos.invalid"));
        return true;
      }
      const photos = [...(state.photos ?? [])];
      if (photos.length < 3) photos.push(photo);
      await setFlow(ctx.from.id, { step: state.step, photos });
      if (photos.length === 3) {
        await ctx.reply(t(language, "photos.full"), {
          reply_markup: new InlineKeyboard().text(t(language, "photos.done"), state.step === "o:photos" ? "o:photos:done" : "p:photos:done"),
        });
      } else {
        await promptPhotos(ctx, photos, state.step === "o:photos" ? "o" : "p");
      }
      return true;
    }
    default:
      return false;
  }
}

export async function cancelFlow(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  const verification = user?.flow_state?.step.startsWith("verification:");
  const upload = clearVerificationUpload(ctx.from.id);
  if (upload) await tryDeleteVerificationMessage(ctx, ctx.from.id, upload.selfieMessageId);
  else if (verification && user?.flow_state?.verificationSelfieMessageId) {
    await tryDeleteVerificationMessage(ctx, ctx.from.id, user.flow_state.verificationSelfieMessageId);
  }
  await setFlow(ctx.from.id, null);
  await showHome(ctx, verification ? "verification.cancelled" : "profile.saved");
}

function distanceLabel(viewer: DatingUser, candidate: DatingUser, language: Language = viewer.language) {
  if (viewer.latitude == null || viewer.longitude == null || candidate.latitude == null || candidate.longitude == null) {
    return cityLabel(candidate.city, language);
  }
  const toRad = (n: number) => (n * Math.PI) / 180;
  const dLat = toRad(candidate.latitude - viewer.latitude);
  const dLon = toRad(candidate.longitude - viewer.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(viewer.latitude)) *
      Math.cos(toRad(candidate.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return t(language, "discovery.distance", {
    distance: Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))),
  });
}

function cardCaption(viewer: DatingUser, candidate: DatingUser) {
  const language = viewer.language;
  return t(language, "discovery.card", {
    name: escapeHtml(candidate.display_name ?? t(language, "status.member")),
    age: candidate.age ?? "—",
    verified: verifiedBadge(candidate, language),
    gender: t(language, "profile.gender", {
      gender: candidate.gender ? genderLabel(candidate.gender, language) : t(language, "status.notSet"),
    }),
    location: escapeHtml(distanceLabel(viewer, candidate, language)),
    bio: escapeHtml(candidate.bio || t(language, "discovery.noBio")),
  });
}

function discoveryKeyboard(candidateId: string, photoIndex: number, count: number, language: Language) {
  return new InlineKeyboard()
    .text(t(language, "discovery.like"), `d:like:${candidateId}`)
    .text(t(language, "discovery.pass"), `d:pass:${candidateId}`)
    .text(t(language, "discovery.superLike"), `d:super:${candidateId}`).row()
    .text(t(language, "discovery.photos", { current: photoIndex + 1, total: count }), `d:photos:${candidateId}:${photoIndex}`)
    .text(t(language, "discovery.report"), `d:report:${candidateId}`);
}

export async function showNextCandidate(ctx: Context) {
  if (!ctx.from) return;
  const viewer = await getUser(ctx.from.id);
  if (!viewer?.is_complete) {
    await ctx.reply(t(viewer?.language ?? "en", "discovery.finishProfile"));
    return;
  }
  if (viewer.is_paused) {
    await ctx.reply(t(viewer.language, "discovery.paused"));
    return;
  }
  if (await getBotSetting("discovery_paused") === "true") {
    await ctx.reply(t(viewer.language, "discovery.globalPaused"));
    return;
  }
  const candidate = await findNextCandidate(viewer);
  if (!candidate || candidate.photos.length === 0) {
    await ctx.reply(t(viewer.language, "discovery.none"));
    return;
  }
  await markViewed(viewer.telegram_id, candidate.telegram_id);
  await ctx.replyWithPhoto(candidate.photos[0]!, {
    caption: cardCaption(viewer, candidate),
    parse_mode: "HTML",
    reply_markup: discoveryKeyboard(candidate.telegram_id, 0, candidate.photos.length, viewer.language),
  });
}

async function clearCardKeyboard(ctx: Context) {
  if (!ctx.callbackQuery || !("message" in ctx.callbackQuery)) return;
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() });
  } catch {
    // The card may already have been edited by a rapid second tap.
  }
}

async function notifyMatch(ctx: Context, firstId: number | string, secondId: string) {
  const first = await getUser(firstId);
  const second = await getUser(secondId);
  if (!first || !second) return;
  const sendFor = async (self: DatingUser, other: DatingUser) => {
    const keyboard = new InlineKeyboard();
    keyboard.text(t(self.language, "matches.view"), `m:view:${other.telegram_id}`).row();
    if (other.username && other.share_username) {
      keyboard.url(t(self.language, "matches.viewTelegram"), `https://t.me/${other.username}`).row();
    }
    keyboard.text(t(self.language, "matches.chat"), `r:start:${other.telegram_id}`);
    if (self.share_phone && self.phone_number) {
      keyboard.row().text(t(self.language, "matches.sharePhone"), `r:sharephone:${other.telegram_id}`);
    }
    await ctx.api.sendMessage(
      self.telegram_id,
      t(self.language, "match.title", { name: escapeHtml(other.display_name ?? t(self.language, "status.member")) }),
      { parse_mode: "HTML", reply_markup: keyboard },
    );
  };
  await Promise.all([
    sendFor(first, second),
    sendFor(second, first),
  ]);
}

async function handleDiscoveryCallback(ctx: Context, viewer: DatingUser, data: string) {
  const [, action, candidateId, indexString] = data.split(":");
  if (!candidateId) return;
  const candidate = await getUser(candidateId);
  if (!candidate || !candidate.is_complete || candidate.is_paused) {
    await ctx.reply(t(viewer.language, "discovery.unavailable"));
    return;
  }

  if (action === "photos") {
    const current = Number(indexString ?? 0);
    const next = (current + 1) % candidate.photos.length;
    await ctx.editMessageMedia({
      type: "photo",
      media: candidate.photos[next]!,
      caption: cardCaption(viewer, candidate),
      parse_mode: "HTML",
    }, { reply_markup: discoveryKeyboard(candidateId, next, candidate.photos.length, viewer.language) });
    return;
  }
  if (action === "report") {
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard()
        .text(t(viewer.language, "discovery.reportSpam"), `d:reason:${candidateId}:spam`)
        .text(t(viewer.language, "discovery.reportFake"), `d:reason:${candidateId}:fake`).row()
        .text(t(viewer.language, "discovery.reportInappropriate"), `d:reason:${candidateId}:inappropriate`)
        .text(t(viewer.language, "discovery.reportUnderage"), `d:reason:${candidateId}:underage`),
    });
    return;
  }
  if (action === "reason") {
    const reason = indexString;
    if (!["spam", "fake", "inappropriate", "underage"].includes(reason ?? "")) return;
    await createReport(viewer.telegram_id, candidateId, reason!);
    await clearCardKeyboard(ctx);
    await ctx.reply(t(viewer.language, "discovery.reportThanks"));
    const admin = process.env.ADMIN_CHAT_ID;
    if (admin) {
      try {
        await ctx.api.sendMessage(admin, `Profile report\nReported user: ${candidateId}\nReporter: ${viewer.telegram_id}\nReason: ${reason}`);
      } catch (error) {
        logger.error({ err: error }, "Failed to send report alert to administrator");
      }
    }
    await showNextCandidate(ctx);
    return;
  }
  if (action === "pass") {
    await clearCardKeyboard(ctx);
    await showNextCandidate(ctx);
    return;
  }
  if (action === "like" || action === "super") {
    const result = await saveLike(viewer.telegram_id, candidateId, action === "super" ? "super" : "like");
    if (result === "limit") {
      await ctx.reply(t(viewer.language, "discovery.likeLimit"));
      return;
    }
    if (action === "super") {
      await ctx.api.sendMessage(candidateId, t(candidate.language, "discovery.superLikeNotice"));
    }
    await clearCardKeyboard(ctx);
    if (result === "matched") await notifyMatch(ctx, viewer.telegram_id, candidateId);
    await showNextCandidate(ctx);
  }
}

export async function showMatches(ctx: Context) {
  if (!ctx.from) return;
  const self = await getUser(ctx.from.id);
  const language = self?.language ?? "en";
  const matches = await getMatches(ctx.from.id);
  if (matches.length === 0) {
    await ctx.reply(t(language, "matches.none"));
    return;
  }
  await ctx.reply(t(language, matches.length === 1 ? "matches.intro.one" : "matches.intro.many", { count: matches.length }));
  for (const match of matches.slice(0, 20)) {
    const username = match.username && match.share_username
      ? t(language, "matches.username", { username: escapeHtml(match.username) })
      : "";
    const keyboard = new InlineKeyboard();
    keyboard.text(t(language, "matches.view"), `m:view:${match.telegram_id}`).row();
    if (match.username && match.share_username) {
      keyboard.url(t(language, "matches.viewTelegram"), `https://t.me/${match.username}`).row();
    }
    keyboard.text(t(language, "matches.chat"), `r:start:${match.telegram_id}`)
      .text(t(language, "matches.reveal"), `r:reveal:${match.telegram_id}`);
    if (self?.share_phone && self.phone_number) {
      keyboard.row().text(t(language, "matches.sharePhone"), `r:sharephone:${match.telegram_id}`);
    }
    await ctx.reply(
      t(language, "matches.card", {
        name: escapeHtml(match.display_name ?? t(language, "status.member")),
        age: match.age ?? "—",
        verified: verifiedBadge(match, language),
        username,
        city: escapeHtml(match.city ? cityLabel(match.city, language) : ""),
      }),
      { parse_mode: "HTML", reply_markup: keyboard },
    );
  }
}

function matchReviewCaption(viewer: DatingUser, match: DatingUser, photoIndex: number) {
  const language = viewer.language;
  const gender = match.gender ? genderLabel(match.gender, language) : t(language, "status.notSet");
  const photoCount = match.photos.length;
  return `${t(language, "discovery.card", {
    name: escapeHtml(match.display_name ?? t(language, "status.member")),
    age: match.age ?? "—",
    verified: verifiedBadge(match, language),
    gender: t(language, "matches.gender", { gender }),
    location: escapeHtml(distanceLabel(viewer, match, language)),
    bio: escapeHtml(match.bio || t(language, "discovery.noBio")),
  })}\n\n${t(language, "matches.photoCount", { current: photoIndex + 1, total: photoCount })}`;
}

function matchReviewKeyboard(self: DatingUser, match: DatingUser, photoIndex: number) {
  const keyboard = new InlineKeyboard();
  if (match.photos.length > 1) {
    const nextIndex = (photoIndex + 1) % match.photos.length;
    keyboard.text(t(self.language, "matches.nextPhoto", { next: nextIndex + 1, total: match.photos.length }), `m:photo:${match.telegram_id}:${nextIndex}`).row();
  }
  if (match.username && match.share_username) {
    keyboard.url(t(self.language, "matches.viewTelegram"), `https://t.me/${match.username}`).row();
  }
  keyboard.text(t(self.language, "matches.chat"), `r:start:${match.telegram_id}`)
    .text(t(self.language, "matches.reveal"), `r:reveal:${match.telegram_id}`);
  if (self.share_phone && self.phone_number) {
    keyboard.row().text(t(self.language, "matches.sharePhone"), `r:sharephone:${match.telegram_id}`);
  }
  return keyboard;
}

async function handleMatchReviewCallback(ctx: Context, viewer: DatingUser, data: string) {
  const [, action, matchId, indexString] = data.split(":");
  if (!matchId || (action !== "view" && action !== "photo")) return;
  const matches = await getMatches(viewer.telegram_id);
  const match = matches.find((item) => item.telegram_id === matchId);
  if (!match || !match.is_complete || match.is_banned) {
    await ctx.reply(t(viewer.language, "matches.unavailable"));
    return;
  }
  if (match.photos.length === 0) {
    await ctx.reply(t(viewer.language, "matches.noPhotos"));
    return;
  }
  const photoIndex = action === "view" ? 0 : Number(indexString);
  if (!Number.isInteger(photoIndex) || photoIndex < 0 || photoIndex >= match.photos.length) return;
  const caption = matchReviewCaption(viewer, match, photoIndex);
  const replyMarkup = matchReviewKeyboard(viewer, match, photoIndex);
  if (action === "photo") {
    await ctx.editMessageMedia(
      { type: "photo", media: match.photos[photoIndex]!, caption, parse_mode: "HTML" },
      { reply_markup: replyMarkup },
    );
  } else {
    await ctx.replyWithPhoto(match.photos[photoIndex]!, {
      caption,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
  }
}

async function handleRelayCallback(ctx: Context, user: DatingUser, data: string) {
  const [, action, otherId] = data.split(":");
  if (!otherId) return;
  const other = await getUser(otherId);
  if (!other) return;
  if (action === "sharephone") {
    const matches = await getMatches(user.telegram_id);
    if (!matches.some((match) => match.telegram_id === other.telegram_id)) {
      await ctx.reply(t(user.language, "phone.onlyMatch"));
      return;
    }
    if (!user.share_phone || !user.phone_number) {
      await ctx.reply(t(user.language, "phone.enableFirst"));
      return;
    }
    await ctx.api.sendContact(
      otherId,
      user.phone_number,
      user.display_name ?? "Telegram member",
    );
    await ctx.reply(t(user.language, "phone.sent"));
    return;
  }
  if (action === "start") {
    const result = await startRelay(user.telegram_id, otherId);
    if (result === "not_matched") {
      await ctx.reply(t(user.language, "match.notMatched"));
      return;
    }
    if (result === "busy") {
      await ctx.reply(t(user.language, "match.busy"));
      return;
    }
    await Promise.all([
      ctx.api.sendMessage(user.telegram_id, t(user.language, "match.with", { name: escapeHtml(other.display_name ?? t(user.language, "status.member")) }), {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text(t(user.language, "match.endButton"), `r:end:${otherId}`)
          .text(t(user.language, "matches.reveal"), `r:reveal:${otherId}`),
      }),
      ctx.api.sendMessage(otherId, t(other.language, "match.with", { name: escapeHtml(user.display_name ?? t(other.language, "status.member")) }), {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text(t(other.language, "match.endButton"), `r:end:${user.telegram_id}`)
          .text(t(other.language, "matches.reveal"), `r:reveal:${user.telegram_id}`),
      }),
    ]);
    return;
  }
  if (action === "end") {
    await endRelay(user.telegram_id, otherId);
    await Promise.all([
      ctx.api.sendMessage(user.telegram_id, t(user.language, "match.ended")),
      ctx.api.sendMessage(otherId, t(other.language, "match.endedByOther")),
    ]);
    return;
  }
  if (action === "reveal") {
    const matches = await getMatches(user.telegram_id);
    if (!matches.some((match) => match.telegram_id === other.telegram_id)) return;
    const ended = await endRelay(user.telegram_id, otherId);
    if (user.username) await setShareUsername(user.telegram_id, true);
    const refreshed = await getUser(user.telegram_id);
    const youToOther = refreshed?.username
      ? t(user.language, "match.reveal.you", { username: escapeHtml(refreshed.username) })
      : t(user.language, "match.reveal.noUsername");
    const otherToYou = other.username && other.share_username
      ? t(user.language, "match.reveal.other", { username: escapeHtml(other.username) })
      : t(user.language, "match.reveal.hidden");
    await ctx.reply([ended ? t(user.language, "match.ended") : "", youToOther, otherToYou].filter(Boolean).join("\n"));
    const recipientText = `${ended ? `${t(other.language, "match.endedByOther")} ` : ""}${refreshed?.username
      ? t(other.language, "match.reveal.sent", { username: escapeHtml(refreshed.username) })
      : t(other.language, "match.reveal.failed")}`;
    await ctx.api.sendMessage(otherId, recipientText);
  }
}

export async function showLikedBy(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  if (!user || !isVip(user)) {
    await ctx.reply(t(user?.language ?? "en", "likes.vipRequired"));
    return;
  }
  const likes = await getIncomingLikes(ctx.from.id);
  if (likes.length === 0) {
    await ctx.reply(t(user.language, "likes.empty"));
    return;
  }
  await ctx.reply(t(user.language, "matches.likedIntro", { count: likes.length }));
  for (const likedBy of likes) {
    if (!likedBy.photos[0]) continue;
    await ctx.replyWithPhoto(likedBy.photos[0], {
      caption: t(user.language, "discovery.card", {
        name: escapeHtml(likedBy.display_name ?? t(user.language, "status.member")),
        age: likedBy.age ?? "—",
        verified: verifiedBadge(likedBy, user.language),
        gender: t(user.language, "profile.gender", {
          gender: likedBy.gender ? genderLabel(likedBy.gender, user.language) : t(user.language, "status.notSet"),
        }),
        location: escapeHtml(distanceLabel(user, likedBy, user.language)),
        bio: escapeHtml(likedBy.bio || t(user.language, "discovery.noBio")),
      }),
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard()
        .text(t(user.language, "matches.likeBack"), `v:like:${likedBy.telegram_id}`)
        .text(t(user.language, "matches.hide"), `v:hide:${likedBy.telegram_id}`),
    });
  }
}

async function handleVipLikeCallback(ctx: Context, user: DatingUser, data: string) {
  const [, action, otherId] = data.split(":");
  if (!otherId || !isVip(user)) return;
  if (action === "hide") {
    await hideProfile(user.telegram_id, otherId);
    await ctx.reply(t(user.language, "matches.hidden"));
    return;
  }
  if (action === "like") {
    const result = await saveLike(user.telegram_id, otherId, "like", true);
    if (result === "matched") {
      await notifyMatch(ctx, user.telegram_id, otherId);
      await ctx.reply(t(user.language, "matches.matched"));
    } else {
      await ctx.reply(t(user.language, "matches.likeSent"));
    }
  }
}

export async function sendVipInvoice(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  if (user && isVip(user)) {
    await ctx.reply(t(user.language, "vip.active", {
      date: user.vip_expires_at?.toLocaleDateString(user.language === "am" ? "am-ET" : "en") ?? "",
    }));
    return;
  }
  const price = Number(process.env.VIP_PRICE_STARS ?? "200");
  if (!Number.isInteger(price) || price < 1) throw new Error("VIP_PRICE_STARS must be a positive whole number");
  await ctx.replyWithInvoice(
    t(user?.language ?? "en", "vip.title"),
    t(user?.language ?? "en", "vip.description"),
    `vip:30:${ctx.from.id}`,
    "XTR",
    [{ label: t(user?.language ?? "en", "vip.label"), amount: price }],
    { provider_token: "" },
  );
}

export async function relayIncomingMessage(ctx: Context) {
  if (!ctx.from || !ctx.message) return;
  const relay = await activeRelay(ctx.from.id);
  if (!relay) return;
  const message = ctx.message;
  if ("text" in message && message.text?.startsWith("/")) return;
  const count = await relayMessageCountLastHour(ctx.from.id);
  if (count >= RELAY_HOURLY_LIMIT) {
    const user = await getUser(ctx.from.id);
    await ctx.reply(t(user?.language ?? "en", "relay.limit"));
    return;
  }
  const recipient = relay.user_a === String(ctx.from.id) ? relay.user_b : relay.user_a;
  try {
    await ctx.api.copyMessage(recipient, message.chat.id, message.message_id);
    await recordRelayMessage(ctx.from.id);
  } catch {
    const user = await getUser(ctx.from.id);
    await ctx.reply(t(user?.language ?? "en", "relay.unsupported"));
  }
}

export async function resolvePayment(ctx: Context) {
  if (!ctx.from || !ctx.message || !("successful_payment" in ctx.message) || !ctx.message.successful_payment) return;
  const payment = ctx.message.successful_payment;
  const expectedPrice = Number(process.env.VIP_PRICE_STARS ?? "200");
  if (
    payment.currency !== "XTR" ||
    payment.total_amount !== expectedPrice ||
    payment.invoice_payload !== `vip:30:${ctx.from.id}`
  ) {
    const user = await getUser(ctx.from.id);
    await ctx.reply(t(user?.language ?? "en", "vip.paymentMismatch"));
    return;
  }
  await extendVip(ctx.from.id, payment.telegram_payment_charge_id, payment.total_amount);
  const user = await getUser(ctx.from.id);
  await ctx.reply(t(user?.language ?? "en", "vip.activated"));
}

export async function cancelRelay(ctx: Context) {
  if (!ctx.from) return;
  const relay = await activeRelay(ctx.from.id);
  if (!relay) return false;
  const otherId = relay.user_a === String(ctx.from.id) ? relay.user_b : relay.user_a;
  await endRelay(ctx.from.id, otherId);
  const [user, other] = await Promise.all([getUser(ctx.from.id), getUser(otherId)]);
  await Promise.all([
    ctx.api.sendMessage(ctx.from.id, t(user?.language ?? "en", "match.ended")),
    ctx.api.sendMessage(otherId, t(other?.language ?? "en", "match.endedByOther")),
  ]);
  return true;
}

export async function confirmAdultStart(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username, telegramLanguage(ctx.from.language_code));
  const user = await getUser(ctx.from.id);
  if (!user) return;
  if (!user.adult_confirmed) {
    await beginStart(ctx);
  } else {
    await showHome(ctx);
  }
}

