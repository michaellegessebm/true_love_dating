import { InlineKeyboard, Keyboard, type Context } from "grammy";
import { logger } from "../lib/logger";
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
  setPreference,
  setShareUsername,
  startRelay,
  updateProfileField,
  type DatingUser,
  type FlowState,
  type Gender,
} from "./store";

const GENDERS: Gender[] = ["woman", "man", "nonbinary"];
const RELAY_HOURLY_LIMIT = 60;

export function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function mainKeyboard() {
  return new Keyboard()
    .text("🔥 Find Matches").text("👤 My Profile").row()
    .text("💞 My Matches").text("👀 Who liked me").row()
    .text("⭐ VIP").resized();
}

export async function showHome(ctx: Context, text = "Choose what you’d like to do.") {
  await ctx.reply(text, { reply_markup: mainKeyboard() });
}

function genderLabel(gender: Gender) {
  return gender === "woman" ? "Woman" : gender === "man" ? "Man" : "Non-binary";
}

function preferenceKeyboard(prefix: "o:pref" | "p:pref", defaultLabel?: string) {
  const keyboard = new InlineKeyboard()
    .text("Women", `${prefix}:woman`).text("Men", `${prefix}:man`).row()
    .text("Non-binary", `${prefix}:nonbinary`).text("Everyone", `${prefix}:any`);
  if (defaultLabel) keyboard.row().text(`Use default: ${defaultLabel}`, `${prefix}:default`);
  return keyboard;
}

function defaultPreferences(gender: Gender | null): Gender[] {
  if (gender === "woman") return ["man"];
  if (gender === "man") return ["woman"];
  return GENDERS;
}

function defaultPreferenceLabel(gender: Gender | null) {
  return gender === "woman" ? "Men" : gender === "man" ? "Women" : "Everyone";
}

export async function beginStart(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username);
  const user = await getUser(ctx.from.id);
  if (!user) throw new Error("Unable to load user after registration");
  if (user.is_complete) {
    await showHome(ctx, `Welcome back, ${user.display_name ?? "there"}.`);
    return;
  }
  if (user.adult_confirmed) {
    if (!user.flow_state) await setFlow(ctx.from.id, { step: "o:name" });
    await promptCurrentOnboarding(ctx, user.flow_state ?? { step: "o:name" });
    return;
  }
  await setFlow(ctx.from.id, { step: "o:adult" });
  await ctx.reply(
    "This service is for adults only. Please confirm that you are 18 or older.",
    {
      reply_markup: new InlineKeyboard()
        .text("I’m 18 or older", "o:adult:yes")
        .text("I’m under 18", "o:adult:no"),
    },
  );
}

export async function beginProfile(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username);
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

async function promptCurrentOnboarding(ctx: Context, state: FlowState) {
  const prompts: Record<string, string> = {
    "o:name": "What name should appear on your profile?",
    "o:age": "How old are you? You must be 18 or older.",
    "o:gender": "How do you describe your gender?",
    "o:preference": "Who would you like to meet?",
    "o:city": "Share your location with the button, or type your city.",
    "o:bio": "Write a short bio (up to 300 characters).",
  };
  if (state.step === "o:adult") {
    await ctx.reply("Please confirm that you are 18 or older.", {
      reply_markup: new InlineKeyboard()
        .text("I’m 18 or older", "o:adult:yes")
        .text("I’m under 18", "o:adult:no"),
    });
  } else if (state.step === "o:gender") {
    await ctx.reply(prompts[state.step]!, {
      reply_markup: new InlineKeyboard()
        .text("Woman", "o:gender:woman").text("Man", "o:gender:man").row()
        .text("Non-binary", "o:gender:nonbinary"),
    });
  } else if (state.step === "o:preference") {
    const user = ctx.from ? await getUser(ctx.from.id) : null;
    await ctx.reply(
      `${prompts[state.step]!} Default is ${defaultPreferenceLabel(user?.gender ?? null)}.`,
      { reply_markup: preferenceKeyboard("o:pref", defaultPreferenceLabel(user?.gender ?? null)) },
    );
  } else if (state.step === "o:city") {
    await ctx.reply(prompts[state.step]!, {
      reply_markup: new Keyboard()
        .requestLocation("Share location")
        .text("Enter city")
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
  const action = prefix === "o" ? "o:photos:done" : "p:photos:done";
  const note = photos.length === 0
    ? "Send 1–3 Telegram photos for your profile."
    : `Added ${photos.length} of 3 photos. Send another, or finish.`;
  await ctx.reply(note, {
    reply_markup: new InlineKeyboard().text("Done adding photos", action),
  });
}

function profileKeyboard(user: DatingUser) {
  const handle = user.username && user.share_username ? "On" : "Off";
  return new InlineKeyboard()
    .text("Name", "p:edit:name").text("Age", "p:edit:age").row()
    .text("Gender", "p:edit:gender").text("Preference", "p:edit:preference").row()
    .text("City / location", "p:edit:city").text("Bio", "p:edit:bio").row()
    .text("Replace photos", "p:edit:photos").text("Age range", "p:edit:age_range").row()
    .text(`Location radius: ${user.max_distance_km} km`, "p:edit:radius").row()
    .text(`Share Telegram username: ${handle}`, "p:share").row()
    .text(`Share phone: ${user.share_phone ? "On" : "Off"}`, "p:phone").row()
    .text(user.is_paused ? "Resume discovery" : "Pause discovery", "p:pause");
}

async function sendProfileMenu(ctx: Context, user: DatingUser) {
  const interest = user.interested_in.map(genderLabel).join(", ") || "Not set";
  const radius = `${user.max_distance_km} km`;
  const caption = [
    `<b>${escapeHtml(user.display_name ?? "Your profile")}</b>, ${user.age ?? "—"}`,
    `Gender: ${user.gender ? genderLabel(user.gender) : "Not set"}`,
    `Interested in: ${escapeHtml(interest)}`,
    `Age filter: ${user.preferred_min_age}–${user.preferred_max_age}`,
    `Location radius: ${radius}`,
    `City: ${escapeHtml(user.city ?? "Not set")}`,
    `Bio: ${escapeHtml(user.bio || "Not set")}`,
    `Phone sharing: ${user.share_phone ? "On for matches" : "Off"}`,
    `Discovery: ${user.is_paused ? "Paused" : "Active"}`,
  ].join("\n");
  await ctx.reply(caption, {
    parse_mode: "HTML",
    reply_markup: profileKeyboard(user),
  });
}

function choiceKeyboard(prefix: string) {
  return new InlineKeyboard()
    .text("Woman", `${prefix}:woman`).text("Man", `${prefix}:man`).row()
    .text("Non-binary", `${prefix}:nonbinary`);
}

export async function handleCallback(ctx: Context) {
  if (!ctx.from || !ctx.callbackQuery || !("data" in ctx.callbackQuery) || typeof ctx.callbackQuery.data !== "string") return;
  const data = ctx.callbackQuery.data;
  await ctx.answerCallbackQuery();
  const userId = ctx.from.id;
  const user = await getUser(userId);
  if (!user) return;

  if (data === "o:adult:yes") {
    if (user.flow_state?.step !== "o:adult" || user.adult_confirmed) return;
    await updateProfileField(userId, "adult_confirmed", true);
    await setFlow(userId, { step: "o:name" });
    await ctx.reply("What name should appear on your profile?");
    return;
  }
  if (data === "o:adult:no") {
    if (user.flow_state?.step !== "o:adult") return;
    await setFlow(userId, null);
    await ctx.reply("This bot is only available to people aged 18 or older.");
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
      `Who would you like to meet? Default is ${defaultPreferenceLabel(gender)}.`,
      { reply_markup: preferenceKeyboard("o:pref", defaultPreferenceLabel(gender)) },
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
    await ctx.reply("Share your location with the button, or type your city.", {
      reply_markup: new Keyboard().requestLocation("Share location").text("Enter city").resized().oneTime(),
    });
    return;
  }
  if (data.startsWith("o:photos:done") || data.startsWith("p:photos:done")) {
    const state = user.flow_state;
    if (!state || state.step !== (data.startsWith("o:") ? "o:photos" : "p:photos")) return;
    const photos = state.photos ?? [];
    if (photos.length < 1) {
      await ctx.reply("Add at least one photo before finishing.");
      return;
    }
    await setPhotos(userId, photos);
    if (state.step === "o:photos") {
      await updateProfileField(userId, "is_complete", true);
      await setFlow(userId, null);
      await showHome(ctx, "Your profile is ready. Use Find Matches to start discovering.");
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
      await ctx.reply("Choose your gender.", { reply_markup: choiceKeyboard("p:gender") });
      return;
    }
    if (field === "preference") {
      await ctx.reply("Choose who you’d like to meet.", {
        reply_markup: preferenceKeyboard("p:pref", defaultPreferenceLabel(user.gender)),
      });
      return;
    }
    if (field === "age_range") {
      await setFlow(userId, { step: "p:age_min" });
      await ctx.reply("Send the minimum age you want to see (18–120).");
      return;
    }
    if (field === "radius") {
      await ctx.reply("Choose how far away profiles can be.", {
        reply_markup: new InlineKeyboard()
          .text("25 km", "p:radius:25").text("50 km", "p:radius:50").row()
          .text("100 km", "p:radius:100").text("250 km", "p:radius:250"),
      });
      return;
    }
    const prompts: Record<string, string> = {
      name: "Send your display name.",
      age: "Send your age. You must be 18 or older.",
      city: "Share your location or send your city name.",
      bio: "Send your bio (up to 300 characters).",
      photos: "Send 1–3 replacement photos. This replaces your current photos.",
    };
    if (!prompts[field]) return;
    const stateStep = `p:${field}`;
    await setFlow(userId, field === "photos" ? { step: stateStep, photos: [] } : { step: stateStep });
    if (field === "city") {
      await ctx.reply(prompts[field]!, {
        reply_markup: new Keyboard().requestLocation("Share location").text("Enter city").resized().oneTime(),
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
        "Phone sharing is optional. Share your own contact here to enable per-match phone sharing.",
        {
          reply_markup: new Keyboard()
            .requestContact("Share my phone")
            .text("Cancel")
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
      await ctx.reply("Set a Telegram username in Telegram settings first, then enable sharing here.");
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
  const text = "text" in ctx.message ? (ctx.message.text ?? "").trim() : "";
  const photo = "photo" in ctx.message ? ctx.message.photo?.at(-1)?.file_id : undefined;

  switch (state.step) {
    case "o:name":
    case "p:name": {
      if (text.length < 1 || text.length > 40) {
        await ctx.reply("Use a name between 1 and 40 characters.");
        return true;
      }
      await updateProfileField(ctx.from.id, "display_name", text);
      if (state.step === "o:name") {
        await setFlow(ctx.from.id, { step: "o:age" });
        await ctx.reply("How old are you? You must be 18 or older.");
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
        await ctx.reply("Enter a whole-number age from 18 to 120.");
        return true;
      }
      await updateProfileField(ctx.from.id, "age", age);
      if (state.step === "o:age") {
        await setFlow(ctx.from.id, { step: "o:gender" });
        await ctx.reply("How do you describe your gender?", {
          reply_markup: new InlineKeyboard()
            .text("Woman", "o:gender:woman").text("Man", "o:gender:man").row()
            .text("Non-binary", "o:gender:nonbinary"),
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
        await ctx.reply("Enter a whole-number minimum age from 18 to 120.");
        return true;
      }
      await setFlow(ctx.from.id, { step: "p:age_max", minAge });
      await ctx.reply(`Send the maximum age (${minAge}–120).`);
      return true;
    }
    case "p:age_max": {
      const maxAge = Number(text);
      const minAge = state.minAge ?? 18;
      if (!Number.isInteger(maxAge) || maxAge < minAge || maxAge > 120) {
        await ctx.reply(`Enter a whole-number maximum age from ${minAge} to 120.`);
        return true;
      }
      await setAgeRange(ctx.from.id, minAge, maxAge);
      await setFlow(ctx.from.id, null);
      const updated = await getUser(ctx.from.id);
      if (updated) await sendProfileMenu(ctx, updated);
      return true;
    }
    case "p:phone": {
      if (text.toLowerCase() === "cancel") {
        await setFlow(ctx.from.id, null);
        await ctx.reply("Phone sharing was not changed.", { reply_markup: { remove_keyboard: true } });
        const updated = await getUser(ctx.from.id);
        if (updated) await sendProfileMenu(ctx, updated);
        return true;
      }
      const contact = "contact" in ctx.message ? ctx.message.contact : undefined;
      if (!contact?.phone_number || contact.user_id !== ctx.from.id) {
        await ctx.reply("Use Share my phone to send your own Telegram contact, or choose Cancel.");
        return true;
      }
      await setPhoneSharing(ctx.from.id, contact.phone_number);
      await setFlow(ctx.from.id, null);
      await ctx.reply("Phone sharing is enabled. You choose when to share it with each match.", {
        reply_markup: { remove_keyboard: true },
      });
      const updated = await getUser(ctx.from.id);
      if (updated) await sendProfileMenu(ctx, updated);
      return true;
    }
    case "o:city":
    case "p:city": {
      if (text.toLowerCase() === "enter city") {
        await ctx.reply("Type your city name.");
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
        await ctx.reply("Send a city name between 2 and 80 characters, or use Share location.");
        return true;
      }
      if (state.step === "o:city") {
        await setFlow(ctx.from.id, { step: "o:bio" });
        await ctx.reply("Write a short bio (up to 300 characters).", { reply_markup: { remove_keyboard: true } });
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
        await ctx.reply("Send a bio between 1 and 300 characters.");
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
        await ctx.reply("Please send a photo, or choose Done adding photos after adding at least one.");
        return true;
      }
      const photos = [...(state.photos ?? [])];
      if (photos.length < 3) photos.push(photo);
      await setFlow(ctx.from.id, { step: state.step, photos });
      if (photos.length === 3) {
        await ctx.reply("You have added three photos. Tap Done to save them.", {
          reply_markup: new InlineKeyboard().text("Done adding photos", state.step === "o:photos" ? "o:photos:done" : "p:photos:done"),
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
  await setFlow(ctx.from.id, null);
  await showHome(ctx, "Cancelled. Your saved profile information was kept.");
}

function distanceLabel(viewer: DatingUser, candidate: DatingUser) {
  if (viewer.latitude == null || viewer.longitude == null || candidate.latitude == null || candidate.longitude == null) {
    return candidate.city ?? "Location not set";
  }
  const toRad = (n: number) => (n * Math.PI) / 180;
  const dLat = toRad(candidate.latitude - viewer.latitude);
  const dLon = toRad(candidate.longitude - viewer.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(viewer.latitude)) *
      Math.cos(toRad(candidate.latitude)) *
      Math.sin(dLon / 2) ** 2;
  return `${Math.round(6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)))} km away`;
}

function cardCaption(viewer: DatingUser, candidate: DatingUser) {
  return `<b>${escapeHtml(candidate.display_name ?? "Member")}, ${candidate.age}</b>\n${escapeHtml(distanceLabel(viewer, candidate))}\n\n${escapeHtml(candidate.bio || "No bio yet.")}`;
}

function discoveryKeyboard(candidateId: string, photoIndex: number, count: number) {
  return new InlineKeyboard()
    .text("❤️ Like", `d:like:${candidateId}`)
    .text("👎 Pass", `d:pass:${candidateId}`)
    .text("💌 Super Like", `d:super:${candidateId}`).row()
    .text(`📸 Photos (${photoIndex + 1}/${count})`, `d:photos:${candidateId}:${photoIndex}`)
    .text("⚠️ Report", `d:report:${candidateId}`);
}

export async function showNextCandidate(ctx: Context) {
  if (!ctx.from) return;
  const viewer = await getUser(ctx.from.id);
  if (!viewer?.is_complete) {
    await ctx.reply("Finish your profile first with /profile.");
    return;
  }
  if (viewer.is_paused) {
    await ctx.reply("Discovery is paused. Resume it in /profile to browse.");
    return;
  }
  if (await getBotSetting("discovery_paused") === "true") {
    await ctx.reply("Discovery is temporarily paused by the administrator. Try again later.");
    return;
  }
  const candidate = await findNextCandidate(viewer);
  if (!candidate || candidate.photos.length === 0) {
    await ctx.reply("No new profiles are available right now. Try again later.");
    return;
  }
  await markViewed(viewer.telegram_id, candidate.telegram_id);
  await ctx.replyWithPhoto(candidate.photos[0]!, {
    caption: cardCaption(viewer, candidate),
    parse_mode: "HTML",
    reply_markup: discoveryKeyboard(candidate.telegram_id, 0, candidate.photos.length),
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
    keyboard.text("👀 View profile", `m:view:${other.telegram_id}`).row();
    if (other.username && other.share_username) {
      keyboard.url("🔗 View Telegram Profile", `https://t.me/${other.username}`).row();
    }
    keyboard.text("💬 Anonymous Chat", `r:start:${other.telegram_id}`);
    if (self.share_phone && self.phone_number) {
      keyboard.row().text("📞 Share my phone", `r:sharephone:${other.telegram_id}`);
    }
    await ctx.api.sendMessage(
      self.telegram_id,
      `You and <b>${escapeHtml(other.display_name ?? "a member")}</b> liked each other. You can chat anonymously or choose to share contact details.`,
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
    await ctx.reply("That profile is no longer available.");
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
    }, { reply_markup: discoveryKeyboard(candidateId, next, candidate.photos.length) });
    return;
  }
  if (action === "report") {
    await ctx.editMessageReplyMarkup({
      reply_markup: new InlineKeyboard()
        .text("Spam", `d:reason:${candidateId}:spam`)
        .text("Fake profile", `d:reason:${candidateId}:fake`).row()
        .text("Inappropriate", `d:reason:${candidateId}:inappropriate`)
        .text("Underage", `d:reason:${candidateId}:underage`),
    });
    return;
  }
  if (action === "reason") {
    const reason = indexString;
    if (!["spam", "fake", "inappropriate", "underage"].includes(reason ?? "")) return;
    await createReport(viewer.telegram_id, candidateId, reason!);
    await clearCardKeyboard(ctx);
    await ctx.reply("Thanks. This profile is hidden from your discovery, and the report was sent for review.");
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
      await ctx.reply("You’ve reached today’s like limit. VIP unlocks unlimited likes: /vip");
      return;
    }
    if (action === "super") {
      await ctx.api.sendMessage(candidateId, "Someone sent you a Super Like. Upgrade to VIP to see who liked you.");
    }
    await clearCardKeyboard(ctx);
    if (result === "matched") await notifyMatch(ctx, viewer.telegram_id, candidateId);
    await showNextCandidate(ctx);
  }
}

export async function showMatches(ctx: Context) {
  if (!ctx.from) return;
  const self = await getUser(ctx.from.id);
  const matches = await getMatches(ctx.from.id);
  if (matches.length === 0) {
    await ctx.reply("No matches yet. Use Find Matches to meet people.");
    return;
  }
  await ctx.reply(`You have ${matches.length} match${matches.length === 1 ? "" : "es"}. Tap View profile to review their photos and information, or choose a chat action.`);
  for (const match of matches.slice(0, 20)) {
    const username = match.username && match.share_username
      ? `\nTelegram: @${escapeHtml(match.username)}`
      : "";
    const keyboard = new InlineKeyboard();
    keyboard.text("👀 View profile", `m:view:${match.telegram_id}`).row();
    if (match.username && match.share_username) {
      keyboard.url("🔗 View Telegram Profile", `https://t.me/${match.username}`).row();
    }
    keyboard.text("💬 Anonymous Chat", `r:start:${match.telegram_id}`)
      .text("🤝 Reveal Username", `r:reveal:${match.telegram_id}`);
    if (self?.share_phone && self.phone_number) {
      keyboard.row().text("📞 Share my phone", `r:sharephone:${match.telegram_id}`);
    }
    await ctx.reply(
      `<b>${escapeHtml(match.display_name ?? "Member")}, ${match.age}</b>${username}\n${escapeHtml(match.city ?? "")}`,
      { parse_mode: "HTML", reply_markup: keyboard },
    );
  }
}

function matchReviewCaption(viewer: DatingUser, match: DatingUser, photoIndex: number) {
  const gender = match.gender ? genderLabel(match.gender) : "Not set";
  const photoCount = match.photos.length;
  return `<b>${escapeHtml(match.display_name ?? "Member")}, ${match.age ?? "—"}</b>\nGender: ${gender}\n${escapeHtml(distanceLabel(viewer, match))}\n\n${escapeHtml(match.bio || "No bio yet.")}\n\nPhoto ${photoIndex + 1}/${photoCount}`;
}

function matchReviewKeyboard(self: DatingUser, match: DatingUser, photoIndex: number) {
  const keyboard = new InlineKeyboard();
  if (match.photos.length > 1) {
    const nextIndex = (photoIndex + 1) % match.photos.length;
    keyboard.text(`📸 Next photo (${nextIndex + 1}/${match.photos.length})`, `m:photo:${match.telegram_id}:${nextIndex}`).row();
  }
  if (match.username && match.share_username) {
    keyboard.url("🔗 View Telegram Profile", `https://t.me/${match.username}`).row();
  }
  keyboard.text("💬 Anonymous Chat", `r:start:${match.telegram_id}`)
    .text("🤝 Reveal Username", `r:reveal:${match.telegram_id}`);
  if (self.share_phone && self.phone_number) {
    keyboard.row().text("📞 Share my phone", `r:sharephone:${match.telegram_id}`);
  }
  return keyboard;
}

async function handleMatchReviewCallback(ctx: Context, viewer: DatingUser, data: string) {
  const [, action, matchId, indexString] = data.split(":");
  if (!matchId || (action !== "view" && action !== "photo")) return;
  const matches = await getMatches(viewer.telegram_id);
  const match = matches.find((item) => item.telegram_id === matchId);
  if (!match || !match.is_complete || match.is_banned) {
    await ctx.reply("That matched profile is no longer available.");
    return;
  }
  if (match.photos.length === 0) {
    await ctx.reply("This match has no profile photos available.");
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
      await ctx.reply("Phone numbers can only be shared with a match.");
      return;
    }
    if (!user.share_phone || !user.phone_number) {
      await ctx.reply("Enable phone sharing in /profile and send your own contact first.");
      return;
    }
    await ctx.api.sendContact(
      otherId,
      user.phone_number,
      user.display_name ?? "Telegram member",
    );
    await ctx.reply("Your phone number was shared with this match.");
    return;
  }
  if (action === "start") {
    const result = await startRelay(user.telegram_id, otherId);
    if (result === "not_matched") {
      await ctx.reply("You can only start a relay with an existing match.");
      return;
    }
    if (result === "busy") {
      await ctx.reply("You or your match already has an active anonymous chat. End it before starting another.");
      return;
    }
    await Promise.all([
      ctx.api.sendMessage(user.telegram_id, `Anonymous chat with ${escapeHtml(other.display_name ?? "your match")} is active. Send text, photos, or stickers here.`, {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text("🛑 End Relay", `r:end:${otherId}`)
          .text("🤝 Reveal Username", `r:reveal:${otherId}`),
      }),
      ctx.api.sendMessage(otherId, `Anonymous chat with ${escapeHtml(user.display_name ?? "your match")} is active. Send text, photos, or stickers here.`, {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text("🛑 End Relay", `r:end:${user.telegram_id}`)
          .text("🤝 Reveal Username", `r:reveal:${user.telegram_id}`),
      }),
    ]);
    return;
  }
  if (action === "end") {
    await endRelay(user.telegram_id, otherId);
    await Promise.all([
      ctx.api.sendMessage(user.telegram_id, "Anonymous chat ended."),
      ctx.api.sendMessage(otherId, "Your match ended the anonymous chat."),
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
      ? `Your Telegram username is @${escapeHtml(refreshed.username)}.`
      : "Add a Telegram username in your Telegram settings before revealing.";
    const otherToYou = other.username && other.share_username
      ? `Your match shared their Telegram username: @${escapeHtml(other.username)}.`
      : "Your match has not shared a Telegram username.";
    await ctx.reply(`${ended ? "Anonymous chat ended.\n" : ""}${youToOther}\n${otherToYou}`);
    const recipientText = `${ended ? "Anonymous chat ended. " : ""}${refreshed?.username
      ? `Your match revealed their Telegram username: @${escapeHtml(refreshed.username)}.`
      : "Your match tried to reveal their username, but no Telegram username is set."}`;
    await ctx.api.sendMessage(otherId, recipientText);
  }
}

export async function showLikedBy(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  if (!user || !isVip(user)) {
    await ctx.reply("See who liked you with VIP. Use /vip to unlock it.");
    return;
  }
  const likes = await getIncomingLikes(ctx.from.id);
  if (likes.length === 0) {
    await ctx.reply("No new likes yet. Check back later.");
    return;
  }
  await ctx.reply(`Here are ${likes.length} people who liked you:`);
  for (const likedBy of likes) {
    if (!likedBy.photos[0]) continue;
    await ctx.replyWithPhoto(likedBy.photos[0], {
      caption: `<b>${escapeHtml(likedBy.display_name ?? "Member")}, ${likedBy.age}</b>\n${escapeHtml(likedBy.city ?? "")}\n\n${escapeHtml(likedBy.bio ?? "")}`,
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard()
        .text("❤️ Like back", `v:like:${likedBy.telegram_id}`)
        .text("Hide", `v:hide:${likedBy.telegram_id}`),
    });
  }
}

async function handleVipLikeCallback(ctx: Context, user: DatingUser, data: string) {
  const [, action, otherId] = data.split(":");
  if (!otherId || !isVip(user)) return;
  if (action === "hide") {
    await hideProfile(user.telegram_id, otherId);
    await ctx.reply("Profile hidden.");
    return;
  }
  if (action === "like") {
    const result = await saveLike(user.telegram_id, otherId, "like", true);
    if (result === "matched") {
      await notifyMatch(ctx, user.telegram_id, otherId);
      await ctx.reply("It’s a match!");
    } else {
      await ctx.reply("Like sent.");
    }
  }
}

export async function sendVipInvoice(ctx: Context) {
  if (!ctx.from) return;
  const user = await getUser(ctx.from.id);
  if (user && isVip(user)) {
    await ctx.reply(`VIP is active until ${user.vip_expires_at?.toLocaleDateString("en")}. It includes unlimited daily likes and See Who Liked You.`);
    return;
  }
  const price = Number(process.env.VIP_PRICE_STARS ?? "200");
  if (!Number.isInteger(price) || price < 1) throw new Error("VIP_PRICE_STARS must be a positive whole number");
  await ctx.replyWithInvoice(
    "VIP for 30 days",
    "See who liked you and send unlimited likes for 30 days.",
    `vip:30:${ctx.from.id}`,
    "XTR",
    [{ label: "VIP — 30 days", amount: price }],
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
    await ctx.reply("You’ve reached the anonymous chat message limit for this hour. Please wait before sending more.");
    return;
  }
  const recipient = relay.user_a === String(ctx.from.id) ? relay.user_b : relay.user_a;
  try {
    await ctx.api.copyMessage(recipient, message.chat.id, message.message_id);
    await recordRelayMessage(ctx.from.id);
  } catch {
    await ctx.reply("That message type could not be relayed. Try text, a photo, or a sticker.");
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
    await ctx.reply("Payment details did not match this VIP order. Contact /paysupport with the Telegram charge ID.");
    return;
  }
  await extendVip(ctx.from.id, payment.telegram_payment_charge_id, payment.total_amount);
  await ctx.reply("VIP is active for 30 days. You can now see who liked you and send unlimited likes.");
}

export async function cancelRelay(ctx: Context) {
  if (!ctx.from) return;
  const relay = await activeRelay(ctx.from.id);
  if (!relay) return false;
  const otherId = relay.user_a === String(ctx.from.id) ? relay.user_b : relay.user_a;
  await endRelay(ctx.from.id, otherId);
  await Promise.all([
    ctx.api.sendMessage(ctx.from.id, "Anonymous chat ended."),
    ctx.api.sendMessage(otherId, "Your match ended the anonymous chat."),
  ]);
  return true;
}

export async function confirmAdultStart(ctx: Context) {
  if (!ctx.from) return;
  await ensureUser(ctx.from.id, ctx.from.username);
  const user = await getUser(ctx.from.id);
  if (!user) return;
  if (!user.adult_confirmed) {
    await beginStart(ctx);
  } else {
    await showHome(ctx);
  }
}

