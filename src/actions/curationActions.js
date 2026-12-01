"use server";

import { revalidatePath } from "next/cache";
import { invalidateCuration } from "@/lib/cache/invalidate";
import {
  addCuratedNews,
  removeCuratedNews,
  toggleCuratedNews,
  updateCuratedNewsPriorities,
  saveCuratedNewsBatch,
  getCuratedNewsType,
} from "@/repositories/curationRepository";
import { recordAuditLog } from "@/repositories/analyticsRepository";
import { notifyAdmins } from "@/repositories/notificationRepository";
import { curatedItemSchema, curatedBatchSchema, formatZodError } from "@/schemas";
import { getCurrentUser } from "@/lib/auth/server";

const ALLOWED_CURATION_ROLES = ["super_admin", "admin", "editor_in_chief"];

export async function addCuratedNewsAction(prevState, formData) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser || !ALLOWED_CURATION_ROLES.includes(currentUser.role)) {
      return { success: false, message: "কিউরেশন ব্যবস্থাপনার অনুমতি আপনার নেই।" };
    }

    const rawData = {
      type: formData.get("type")?.toString().trim(),
      articleId: formData.get("articleId")?.toString().trim() || null,
      customTitle: formData.get("customTitle")?.toString().trim() || null,
      customUrl: formData.get("customUrl")?.toString().trim() || null,
      priority: formData.get("priority")?.toString() || "0",
    };

    const validated = curatedItemSchema.parse(rawData);

    await addCuratedNews({
      type: validated.type,
      articleId: validated.articleId,
      customTitle: validated.customTitle || "",
      customUrl: validated.customUrl || "",
      priority: validated.priority,
    });

    await recordAuditLog({
      userId: currentUser.id,
      action: "add_curation",
      targetType: "curated_news",
      details: { type: validated.type, articleId: validated.articleId, customTitle: validated.customTitle },
    });

    invalidateCuration(validated.type);
    revalidatePath("/admin");

    return {
      success: true,
      message: `আইটেমটি সফলভাবে ${validated.type === "handpicked" ? "বাছাইকৃত" : "জরুরি সংবাদ"} তালিকায় যুক্ত হয়েছে!`,
    };
  } catch (error) {
    console.error("[Curation] addCuratedNewsAction error:", error);
    return { success: false, message: formatZodError(error, "আইটেম যুক্ত করা সম্ভব হয়নি।") };
  }
}

export async function removeCuratedNewsAction(id) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser || !ALLOWED_CURATION_ROLES.includes(currentUser.role)) {
      return { success: false, message: "কিউরেশন ব্যবস্থাপনার অনুমতি আপনার নেই।" };
    }

    if (!id) return { success: false, message: "আইডি আবশ্যক।" };
    const res = await removeCuratedNews(id);

    await recordAuditLog({
      userId: currentUser.id,
      action: "remove_curation",
      targetType: "curated_news",
      targetId: id,
    });

    if (res?.type) {
      invalidateCuration(res.type);
    } else {
      invalidateCuration("handpicked");
      invalidateCuration("breaking");
    }
    revalidatePath("/admin");
    return { success: true, message: "আইটেমটি তালিকা থেকে সরানো হয়েছে।" };
  } catch (error) {
    console.error("[Curation] removeCuratedNewsAction error:", error);
    return { success: false, message: formatZodError(error, "আইটেমটি তালিকা থেকে সরানো যায়নি।") };
  }
}

export async function toggleCuratedNewsAction(id, currentActive) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser || !ALLOWED_CURATION_ROLES.includes(currentUser.role)) {
      return { success: false, message: "কিউরেশন ব্যবস্থাপনার অনুমতি আপনার নেই।" };
    }

    if (!id) return { success: false, message: "আইডি আবশ্যক।" };
    const res = await toggleCuratedNews(id, currentActive);

    await recordAuditLog({
      userId: currentUser.id,
      action: "toggle_curation",
      targetType: "curated_news",
      targetId: id,
      details: { active: currentActive ? 0 : 1 },
    });

    if (res?.type) {
      invalidateCuration(res.type);
    } else {
      invalidateCuration("handpicked");
      invalidateCuration("breaking");
    }
    revalidatePath("/admin");
    return { success: true };
  } catch (error) {
    console.error("[Curation] toggleCuratedNewsAction error:", error);
    return { success: false, message: formatZodError(error, "আইটেমের অবস্থা পরিবর্তন করা যায়নি।") };
  }
}

export async function reorderCuratedNewsAction(orderedIds) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser || !ALLOWED_CURATION_ROLES.includes(currentUser.role)) {
      return { success: false, message: "কিউরেশন ব্যবস্থাপনার অনুমতি আপনার নেই।" };
    }

    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return { success: false, message: "অবৈধ তথ্য" };
    }
    await updateCuratedNewsPriorities(orderedIds);

    await recordAuditLog({
      userId: currentUser.id,
      action: "reorder_curation",
      targetType: "curated_news",
      details: { count: orderedIds.length },
    });

    const curType = await getCuratedNewsType(orderedIds[0]);

    if (curType) {
      invalidateCuration(curType);
    } else {
      invalidateCuration("handpicked");
      invalidateCuration("breaking");
    }
    revalidatePath("/admin");
    return { success: true };
  } catch (error) {
    console.error("[Curation] reorderCuratedNewsAction error:", error);
    return { success: false, message: formatZodError(error, "ক্রম হালনাগাদ করা যায়নি।") };
  }
}

export async function saveCuratedBatchAction(type, items) {
  try {
    const currentUser = await getCurrentUser();
    if (!currentUser || !ALLOWED_CURATION_ROLES.includes(currentUser.role)) {
      return { success: false, message: "কিউরেশন ব্যবস্থাপনার অনুমতি আপনার নেই।" };
    }

    if (!type || (type !== "handpicked" && type !== "breaking")) {
      return { success: false, message: "অবৈধ কিউরেশন ধরন।" };
    }

    const validatedItems = curatedBatchSchema.parse(items);

    const seenArticles = new Set();
    for (const item of validatedItems) {
      const artId = item.article_id || item.articleId;
      if (artId) {
        if (seenArticles.has(artId)) {
          return {
            success: false,
            message: "তালিকায় একই সংবাদ একাধিকবার যুক্ত রয়েছে। অনুলিপিটি সরিয়ে পুনরায় সংরক্ষণ করুন।",
          };
        }
        seenArticles.add(artId);
      }
    }

    await saveCuratedNewsBatch(type, validatedItems);

    await recordAuditLog({
      userId: currentUser.id,
      action: "batch_update_curation",
      targetType: "curated_news",
      details: { type, count: validatedItems.length },
    });

    if (currentUser.role === "super_admin" || currentUser.role === "superadmin") {
      const typeBn = type === "handpicked" ? "বাছাইকৃত সংবাদ" : "জরুরি সংবাদ";
      await notifyAdmins({
        type: "admin_curation_updated",
        title: `${typeBn} তালিকা হালনাগাদ`,
        message: `সুপার অ্যাডমিন কর্তৃক ${typeBn} তালিকা হালনাগাদ করা হয়েছে।`,
        targetType: "curated_news",
        actionBy: currentUser.username,
      });
    }

    invalidateCuration(type);
    revalidatePath("/admin");

    return {
      success: true,
      message: "পরিবর্তনগুলো সফলভাবে ডেটাবেসে সংরক্ষিত ও লাইভ ওয়েবসাইটে আপডেট হয়েছে!",
    };
  } catch (error) {
    console.error("[Curation] saveCuratedBatchAction error:", error);
    return { success: false, message: formatZodError(error, "সংরক্ষণ সম্পন্ন করা যায়নি।") };
  }
}
