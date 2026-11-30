import { NextRequest, NextResponse } from "next/server";
import { sincronizarSedesIncluidas } from "@/lib/billing/sedes-incluidas";
import { prisma } from "@/lib/prisma";
import { createCustomer, createCheckoutForSubscription, cancelSubscription, getCustomerPortalUrl, pauseSubscription, resumeSubscription } from "@/lib/stripe-subscriptions";
import { isStripeConfigured, stripeUnavailableResponse } from "@/lib/stripe";
import { getAdminSession } from "@/lib/admin-auth";
import { logAdminClinicMutation } from "@/lib/admin-audit";
import { CLINIC_OVERRIDE_SELECT } from "@/lib/billing/plan-overrides";

export async function POST(req: NextRequest) {
  const admin = await getAdminSession();
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isStripeConfigured()) return NextResponse.json(stripeUnavailableResponse(), { status: 503 });

  try {
    const body = await req.json();
    const { action, clinicId } = body;

    const clinic = await prisma.clinic.findUnique({
      where: { id: clinicId },
      select: {
        id: true, name: true, email: true, stripeCustomerId: true, stripeSubscriptionId: true,
        // Para la exención de IVA de las clínicas de antes (iva-cobro.ts).
        createdAt: true, subscriptionId: true,
        // Medición (Meta): «primera contratación» se estampa al generar el enlace.
        nextBillingDate: true,
        ...CLINIC_OVERRIDE_SELECT,
      },
    });
    if (!clinic) return NextResponse.json({ error: "Clinic not found" }, { status: 404 });

    if (action === "create_subscription") {
      let customerId = clinic.stripeCustomerId;
      if (!customerId) {
        customerId = await createCustomer(clinic.email ?? "", clinic.name);
        await prisma.clinic.update({ where: { id: clinicId }, data: { stripeCustomerId: customerId } });
      }

      const url = await createCheckoutForSubscription({
        customerId,
        plan: body.plan ?? clinic.plan,
        clinicId,
        clinic,
        successUrl: `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/settings?stripe=subscription_success`,
        cancelUrl: `${process.env.NEXT_PUBLIC_APP_URL}/dashboard/settings?stripe=subscription_cancelled`,
      });

      await logAdminClinicMutation({
        req, admin: admin.user, clinicId,
        entityType: "admin-billing", entityId: clinicId, action: "update",
        after: { op: "create_subscription", plan: body.plan ?? clinic.plan, stripeCustomerId: customerId },
      });
      return NextResponse.json({ url });
    }

    if (action === "cancel_subscription") {
      if (!clinic.stripeSubscriptionId) return NextResponse.json({ error: "No active subscription" }, { status: 400 });
      await cancelSubscription(clinic.stripeSubscriptionId);
      await prisma.clinic.update({
        where: { id: clinicId },
        data: { subscriptionStatus: "cancelled", stripeSubscriptionId: null },
      });
      await sincronizarSedesIncluidas(clinicId);
      await logAdminClinicMutation({
        req, admin: admin.user, clinicId,
        entityType: "admin-billing", entityId: clinicId, action: "update",
        after: { op: "cancel_subscription", subscriptionStatus: "cancelled" },
      });
      return NextResponse.json({ success: true });
    }

    if (action === "customer_portal") {
      if (!clinic.stripeCustomerId) return NextResponse.json({ error: "No Stripe customer" }, { status: 400 });
      const url = await getCustomerPortalUrl(clinic.stripeCustomerId, `${process.env.NEXT_PUBLIC_APP_URL}/admin/payments`);
      return NextResponse.json({ url });
    }

    if (action === "pause_subscription") {
      if (!clinic.stripeSubscriptionId) return NextResponse.json({ error: "No active subscription" }, { status: 400 });
      await pauseSubscription(clinic.stripeSubscriptionId);
      await prisma.clinic.update({ where: { id: clinicId }, data: { subscriptionStatus: "paused" } });
      await sincronizarSedesIncluidas(clinicId);
      console.log("[ADMIN] pause_subscription", { clinicId, subscriptionId: clinic.stripeSubscriptionId });
      await logAdminClinicMutation({
        req, admin: admin.user, clinicId,
        entityType: "admin-billing", entityId: clinicId, action: "update",
        after: { op: "pause_subscription", subscriptionStatus: "paused" },
      });
      return NextResponse.json({ success: true });
    }

    if (action === "resume_subscription") {
      if (!clinic.stripeSubscriptionId) return NextResponse.json({ error: "No subscription" }, { status: 400 });
      await resumeSubscription(clinic.stripeSubscriptionId);
      await prisma.clinic.update({ where: { id: clinicId }, data: { subscriptionStatus: "active" } });
      await sincronizarSedesIncluidas(clinicId);
      console.log("[ADMIN] resume_subscription", { clinicId, subscriptionId: clinic.stripeSubscriptionId });
      await logAdminClinicMutation({
        req, admin: admin.user, clinicId,
        entityType: "admin-billing", entityId: clinicId, action: "update",
        after: { op: "resume_subscription", subscriptionStatus: "active" },
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error: any) {
    console.error("Admin Stripe error:", error);
    return NextResponse.json({ error: error.message ?? "Internal error" }, { status: 500 });
  }
}
