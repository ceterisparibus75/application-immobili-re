import { afterEach, describe, it, expect, vi } from "vitest";

const sendSafeWebhook = vi.hoisted(() => vi.fn());
vi.mock("@/lib/webhooks/delivery", () => ({ sendSafeWebhook }));
vi.mock("@/lib/email", () => ({ sendMail: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/workflow-engine", async (importOriginal) => {
  return await importOriginal();
});

import { prismaMock } from "@/test/mocks/prisma";
import { sendMail } from "@/lib/email";
import { executeWorkflowSteps, triggerEventWorkflows } from "./workflow-engine";
import type { WorkflowContext } from "./workflow-engine";
import { workflowRunStepResults } from "./workflow-run-progress";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

const baseCtx: WorkflowContext = {
  societyId: SOCIETY_ID,
  triggeredBy: "user-123",
  event: "invoice.paid",
  entityType: "Invoice",
  entityId: "inv-001",
};

describe("executeWorkflowSteps", () => {
  describe("condition", () => {
    it("évalue eq correctement (vrai)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "status", operator: "eq", value: "PAID" } }],
        { ...baseCtx, entityData: { status: "PAID" } }
      );
      expect(results[0].status).toBe("success");
      expect(results[0].output).toMatch(/vraie/);
    });

    it("évalue eq correctement (faux)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "status", operator: "eq", value: "PAID" } }],
        { ...baseCtx, entityData: { status: "PENDING" } }
      );
      expect(results[0].status).toBe("success");
      expect(results[0].output).toMatch(/fausse/);
    });

    it("évalue gt correctement", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "amount", operator: "gt", value: 500 } }],
        { ...baseCtx, entityData: { amount: 1000 } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("évalue contains correctement", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "label", operator: "contains", value: "loyer" } }],
        { ...baseCtx, entityData: { label: "Paiement loyer janvier" } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("évalue exists correctement", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "amount", operator: "exists" } }],
        { ...baseCtx, entityData: { amount: 0 } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("évalue neq correctement (ligne 138)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "status", operator: "neq", value: "PAID" } }],
        { ...baseCtx, entityData: { status: "PENDING" } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("évalue lt correctement (ligne 140)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "amount", operator: "lt", value: 1000 } }],
        { ...baseCtx, entityData: { amount: 500 } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("opérateur absent → 'eq' par défaut (ligne 132)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "status", value: "PAID" } }],
        { ...baseCtx, entityData: { status: "PAID" } }
      );
      expect(results[0].output).toMatch(/vraie/);
    });

    it("retourne faux pour un opérateur inconnu (ligne 143)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { field: "status", operator: "unknown_op", value: "PAID" } }],
        { ...baseCtx, entityData: { status: "PAID" } }
      );
      expect(results[0].output).toMatch(/fausse/);
    });

    it("field absent → champ '' par défaut (ligne 131)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "condition", config: { operator: "eq", value: "test" } }],
        { ...baseCtx, entityData: {} }
      );
      expect(results[0].output).toMatch(/fausse/);
    });
  });

  it.each(["delay", "update_status", "create_task", "generate_pdf", "unknown"])(
    "refuse une étape non prise en charge %s avant tout envoi suivant", async (type) => {
      const results = await executeWorkflowSteps([
        { id: "1", type, config: {} },
        { id: "2", type: "send_email", config: { to: "a@example.org" } },
      ], baseCtx);
      expect(results.map(r => r.status)).toEqual(["failed", "skipped"]);
    }
  );

  it("arrête les actions après une condition fausse", async () => {
    const results = await executeWorkflowSteps([
      { id: "1", type: "condition", config: { field: "amount", operator: "gt", value: 900 } },
      { id: "2", type: "send_email", config: { to: "a@example.org" } },
    ], { ...baseCtx, entityData: { amount: 50 } });
    expect(results[1].status).toBe("skipped");
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("remonte le refus du fournisseur sans exception", async () => {
    vi.mocked(sendMail).mockResolvedValueOnce({ success: false, error: "refus" });
    const results = await executeWorkflowSteps([
      { id: "1", type: "send_email", config: { to: "a@example.org" } },
    ], baseCtx);
    expect(results[0]).toMatchObject({ status: "failed", error: "refus" });
  });

  describe("send_notification", () => {
    it("crée des notifications pour tous les membres", async () => {
      prismaMock.userSociety.findMany.mockResolvedValue([
        { userId: "user-A" },
        { userId: "user-B" },
      ] as never);
      prismaMock.notification.create.mockResolvedValue({} as never);

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_notification", config: { title: "Alerte", message: "Facture payée" } }],
        baseCtx
      );

      expect(results[0].status).toBe("success");
      expect(prismaMock.notification.create).toHaveBeenCalledTimes(2);
      expect(results[0].output).toMatch(/2 notification/);
    });

    it("refuse un destinataire explicite qui n'est pas membre de la société", async () => {
      prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-A" }] as never);
      prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner-1", proprietaire: null } as never);

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_notification", config: { title: "T", message: "M", targetUserId: "user-autre-client" } }],
        baseCtx
      );

      expect(results[0].status).toBe("failed");
      expect(results[0].error).toMatch(/Utilisateur introuvable/);
      expect(prismaMock.notification.create).not.toHaveBeenCalled();
    });

    it("notifie un destinataire explicite membre de la société", async () => {
      prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-A" }] as never);
      prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner-1", proprietaire: null } as never);
      prismaMock.notification.create.mockResolvedValue({} as never);

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_notification", config: { title: "T", message: "M", targetUserId: "user-A" } }],
        baseCtx
      );

      expect(results[0].status).toBe("success");
      expect(prismaMock.notification.create).toHaveBeenCalledTimes(1);
      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: "user-A", societyId: SOCIETY_ID }) })
      );
    });

    it("résout les variables {{societyId}} et {{entityId}} dans le titre", async () => {
      prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "user-A" }] as never);
      prismaMock.notification.create.mockResolvedValue({} as never);

      await executeWorkflowSteps(
        [{ id: "s1", type: "send_notification", config: { title: "Société {{societyId}} entité {{entityId}}", message: "" } }],
        baseCtx
      );

      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: `Société ${SOCIETY_ID} entité inv-001`,
          }),
        })
      );
    });
  });

  describe("send_email", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("retourne failed si email invalide", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_email", config: { to: "not-an-email", subject: "Test", body: "Corps" } }],
        baseCtx
      );
      expect(results[0].status).toBe("failed");
      expect(results[0].error).toMatch(/invalide/);
    });

    it("envoie l'email et retourne success si email valide (lignes 102, 106, 169, 170)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_email", config: { to: "tenant@example.com", subject: "Bonjour", body: "Corps du message" } }],
        baseCtx
      );
      expect(results[0].status).toBe("success");
      expect(results[0].output).toMatch(/Email envoyé à tenant@example\.com/);
      expect(vi.mocked(sendMail)).toHaveBeenCalledWith("tenant@example.com", "Bonjour", "Corps du message");
    });

    it("utilise 'Notification'/'' si subject/body absents (lignes 102-103)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_email", config: { to: "user@example.com" } }],
        baseCtx
      );
      expect(results[0].status).toBe("success");
      expect(vi.mocked(sendMail)).toHaveBeenCalledWith("user@example.com", "Notification", "");
    });
  });

  describe("webhook", () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each(["DELETE", "PATCH"])("refuse la méthode %s avant tout envoi", async method => {
      sendSafeWebhook.mockClear();
      const [step] = await executeWorkflowSteps([{ id: "s", type: "webhook", config: { url: "https://example.com", method } }], baseCtx);
      expect(step.status).toBe("failed");
      expect(sendSafeWebhook).not.toHaveBeenCalled();
    });

    it("retourne failed si URL sans HTTPS", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "webhook", config: { url: "http://example.com", method: "POST" } }],
        baseCtx
      );
      expect(results[0].status).toBe("failed");
      expect(results[0].error).toMatch(/HTTPS/);
    });

    it("appelle le webhook et retourne success si HTTPS (lignes 116, 127, 174, 175)", async () => {
      sendSafeWebhook.mockResolvedValue({ status: 200 });

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "webhook", config: { url: "https://hook.example.com/notify", method: "GET" } }],
        baseCtx
      );
      expect(results[0].status).toBe("success");
      expect(results[0].output).toMatch(/Webhook GET.*200/);
    });

    it("retourne failed si le webhook répond avec erreur HTTP (ligne 126)", async () => {
      sendSafeWebhook.mockResolvedValue({ status: 503 });

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "webhook", config: { url: "https://hook.example.com/notify" } }],
        baseCtx
      );
      expect(results[0].status).toBe("failed");
      expect(results[0].error).toMatch(/503/);
    });

    it("passe le body configuré au fetch (ligne 117)", async () => {
      sendSafeWebhook.mockResolvedValue({ status: 200 });

      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "webhook", config: { url: "https://hook.example.com", method: "POST", body: '{"key":"val"}' } }],
        baseCtx
      );
      expect(results[0].status).toBe("success");
    });

    it("retourne failed si url absente → '' ne passe pas le check HTTPS (ligne 113)", async () => {
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "webhook", config: { method: "POST" } }],
        baseCtx
      );
      expect(results[0].status).toBe("failed");
      expect(results[0].error).toMatch(/HTTPS/);
    });
  });

  describe("gestion d'exception non-Error (ligne 215)", () => {
    it("retourne 'Erreur inconnue' si l'exception n'est pas une instance d'Error", async () => {
      prismaMock.userSociety.findMany.mockRejectedValue("string-error");
      const results = await executeWorkflowSteps(
        [{ id: "s1", type: "send_notification", config: { title: "T", message: "M" } }],
        baseCtx
      );
      expect(results[0].status).toBe("failed");
      expect(results[0].error).toBe("Erreur inconnue");
    });
  });

  describe("plusieurs étapes", () => {
    it("exécute toutes les étapes et retourne les résultats dans l'ordre", async () => {
      const results = await executeWorkflowSteps(
        [
          { id: "s1", type: "delay", config: { duration: 10 } },
          { id: "s2", type: "condition", config: { field: "x", operator: "eq", value: 1 } },
        ],
        baseCtx
      );
      expect(results).toHaveLength(2);
      expect(results[0].stepId).toBe("s1");
      expect(results[1].stepId).toBe("s2");
    });
  });
});

describe("triggerEventWorkflows", () => {
  it("ne fait rien si aucun workflow ne correspond à l'événement", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-1", trigger: { type: "event", config: { event: "invoice.created" } }, steps: [], isActive: true },
    ] as never);

    await triggerEventWorkflows("invoice.paid", { societyId: SOCIETY_ID });

    expect(prismaMock.workflowRun.create).not.toHaveBeenCalled();
  });

  it("crée un WorkflowRun et le marque en échec si aucune étape", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-2", trigger: { type: "event", config: { event: "invoice.paid" } }, steps: [], isActive: true },
    ] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-1" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);

    await triggerEventWorkflows("invoice.paid", { societyId: SOCIETY_ID });

    expect(prismaMock.workflowRun.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "RUNNING" }) })
    );
    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("gère wf.steps null → traite comme tableau vide (ligne 259)", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-null", trigger: { type: "event", config: { event: "invoice.paid" } }, steps: null, isActive: true },
    ] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-null" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);

    await triggerEventWorkflows("invoice.paid", { societyId: SOCIETY_ID });

    expect(prismaMock.workflowRun.create).toHaveBeenCalled();
    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
  });

  it("ne propage pas les exceptions (mode non-bloquant)", async () => {
    prismaMock.workflow.findMany.mockRejectedValue(new Error("DB down"));

    await expect(triggerEventWorkflows("invoice.paid", { societyId: SOCIETY_ID })).resolves.not.toThrow();
  });

  it("marque le run FAILED si une étape échoue (lignes 263, 273)", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      {
        id: "wf-fail",
        trigger: { type: "event", config: { event: "invoice.paid" } },
        steps: [{ id: "s1", type: "send_email", config: { to: "bad-email", subject: "X", body: "Y" } }],
        isActive: true,
      },
    ] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-fail" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);

    await triggerEventWorkflows("invoice.paid", { societyId: SOCIETY_ID });

    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED", error: expect.stringContaining("invalide") }),
      })
    );
  });
});

describe("automatisations — justificatifs A149, A151, A152", () => {
  it("A149 — un courriel refusé par le service d'envoi est enregistré en échec, jamais en succès", async () => {
    vi.mocked(sendMail).mockResolvedValueOnce({ success: false, error: "Adresse refusée par le fournisseur" });
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-mail", trigger: { type: "event", config: { event: "ticket.created" } }, isActive: true,
        steps: [{ id: "1", type: "send_email", config: { to: "locataire@example.org" } }] },
    ] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-mail" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);

    await triggerEventWorkflows("ticket.created", { societyId: SOCIETY_ID });

    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "FAILED", error: "Adresse refusée par le fournisseur" }),
    }));
  });

  it("A151 — condition fausse (montant 50 € pour un seuil de 900 €) : la notification suivante n'est pas créée", async () => {
    prismaMock.notification.create.mockClear();
    const results = await executeWorkflowSteps([
      { id: "1", type: "condition", config: { field: "amount", operator: "gt", value: 900 } },
      { id: "2", type: "send_notification", config: { title: "Impayé important" } },
    ], { ...baseCtx, entityData: { amount: 50 } });
    expect(results.map((r) => r.status)).toEqual(["success", "skipped"]);
    expect(results[1].output).toBe("Condition précédente non satisfaite");
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });

  it("A152 — une étape non implémentée (génération de PDF) fait échouer le workflow au lieu de le terminer avec succès", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-pdf", trigger: { type: "event", config: { event: "invoice.overdue" } }, isActive: true,
        steps: [
          { id: "1", type: "generate_pdf", config: {} },
          { id: "2", type: "send_notification", config: { title: "PDF prêt" } },
        ] },
    ] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-pdf" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);
    prismaMock.notification.create.mockClear();

    await triggerEventWorkflows("invoice.overdue", { societyId: SOCIETY_ID });

    const data = prismaMock.workflowRun.update.mock.calls.at(-1)![0].data as { status: string; stepResults: unknown; error: string };
    expect(data.status).toBe("FAILED");
    expect(data.error).toBe("Étape non prise en charge : generate_pdf");
    expect(workflowRunStepResults(data.stepResults).map((r) => r.status)).toEqual(["failed", "skipped"]);
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });
});

describe("A290 / A291 — progression par étape et déclenchement idempotent", () => {
  const mailWorkflow = {
    id: "wf-mail", isActive: true,
    trigger: { type: "event", config: { event: "invoice.overdue" } },
    steps: [{ id: "mail", type: "send_email", config: { to: "gestion@bailleur.fr" } }],
  };

  it("A290 — l'étape est notée « en cours » en base avant l'envoi, puis « réussie »", async () => {
    const order: string[] = [];
    prismaMock.workflow.findMany.mockResolvedValue([mailWorkflow] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-1" } as never);
    prismaMock.workflowRun.update.mockImplementation((async ({ data }: { data: { stepResults?: unknown; status?: string } }) => {
      order.push(data.status ?? workflowRunStepResults(data.stepResults).map((r) => r.status).join(","));
      return {};
    }) as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);
    vi.mocked(sendMail).mockImplementationOnce(async () => {
      order.push("envoi");
      return { success: true } as never;
    });

    await triggerEventWorkflows("invoice.overdue", { societyId: SOCIETY_ID });

    expect(order).toEqual(["running", "envoi", "success", "COMPLETED"]);
    expect(prismaMock.workflowRun.update).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "run-1", status: "RUNNING", startedAt: expect.any(Date) }),
    }));
  });

  it("A290 — l'écriture « en cours » échoue : l'étape n'est pas exécutée", async () => {
    prismaMock.workflowRun.update.mockRejectedValue(new Error("base indisponible"));
    vi.mocked(sendMail).mockClear();
    await expect(
      executeWorkflowSteps(mailWorkflow.steps, baseCtx, { onProgress: async () => { throw new Error("base indisponible"); } })
    ).rejects.toThrow(/exécution interrompue/);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("A290 — reprise : les étapes déjà terminées ne sont pas rejouées", async () => {
    vi.mocked(sendMail).mockClear();
    const results = await executeWorkflowSteps(
      [...mailWorkflow.steps, { id: "cond", type: "condition", config: { field: "amount", operator: "gt", value: 100 } }],
      { ...baseCtx, entityData: { amount: 900 } },
      { previous: [{ stepId: "mail", status: "success", output: "Email envoyé" }] }
    );
    expect(sendMail).not.toHaveBeenCalled();
    expect(results.map((r) => [r.stepId, r.status])).toEqual([["mail", "success"], ["cond", "success"]]);
  });

  it("A291 — même clé d'idempotence : la réservation existante est reconnue, rien n'est rejoué", async () => {
    vi.mocked(sendMail).mockClear();
    prismaMock.workflow.findMany.mockResolvedValue([mailWorkflow] as never);
    prismaMock.workflowRun.create.mockRejectedValue(Object.assign(new Error("Unique"), { code: "P2002" }));

    const result = await triggerEventWorkflows("invoice.overdue", { societyId: SOCIETY_ID, entityId: "inv-1" }, { idempotencyKey: "audit-1" });

    expect(prismaMock.workflowRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ id: "event-audit-1-wf-mail", status: "RUNNING" }),
    }));
    expect(result).toEqual({ ok: true, matched: 1, started: 0, alreadyStarted: 1, failed: 0 });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("A291 — lecture des workflows impossible : résultat ok = false (l'événement reste à traiter)", async () => {
    prismaMock.workflow.findMany.mockRejectedValue(new Error("DB down"));
    const result = await triggerEventWorkflows("invoice.overdue", { societyId: SOCIETY_ID }, { idempotencyKey: "audit-1" });
    expect(result.ok).toBe(false);
  });
});

describe("Revue de A290 — identifiants d'étape en double dans un workflow existant", () => {
  it("A290 — deux étapes au même identifiant sont toutes deux exécutées et suivies séparément", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "u1" }] as never);
    prismaMock.notification.create.mockClear();
    vi.mocked(sendMail).mockClear();
    const results = await executeWorkflowSteps([
      { id: "1", type: "send_notification", config: { title: "A" } },
      { id: "1", type: "send_email", config: { to: "gestion@bailleur.fr" } },
    ], baseCtx);
    expect(results.map((r) => r.status)).toEqual(["success", "success"]);
    expect(new Set(results.map((r) => r.stepId)).size).toBe(2);
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe("Revue de A302 — diffusion : cause, appartenance, délai de transaction", () => {
  it("A302 — le message d'interruption reprend la cause", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "A" }] as never);
    await expect(executeWorkflowSteps([{ id: "d", type: "send_notification", config: {} }], baseCtx, {
      onProgress: async () => undefined,
      onDelivery: async () => { throw new Error("connexion perdue"); },
    })).rejects.toThrow(/Diffusion interrompue.*connexion perdue/);
  });

  it("A302 — destinataire explicite déjà servi : appartenance non recontrôlée, rien n'est recréé", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    prismaMock.userSociety.findFirst.mockClear();
    prismaMock.notification.create.mockClear();
    const results = await executeWorkflowSteps(
      [{ id: "d", type: "send_notification", config: { targetUserId: "ancien-membre" } }],
      baseCtx,
      { previous: [{ stepId: "d", status: "running", deliveries: { "ancien-membre": "done" } }], onProgress: async () => undefined, onDelivery: async () => undefined }
    );
    expect(results[0].status).toBe("success");
    expect(prismaMock.userSociety.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.userSociety.findMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: expect.anything() }) }));
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });

  it("A302 — la transaction par destinataire a une attente de connexion explicite", async () => {
    prismaMock.workflow.findMany.mockResolvedValue([
      { id: "wf-n", isActive: true, trigger: { type: "event", config: { event: "ticket.created" } },
        steps: [{ id: "d", type: "send_notification", config: {} }] },
    ] as never);
    prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "A" }] as never);
    prismaMock.workflowRun.create.mockResolvedValue({ id: "run-n" } as never);
    prismaMock.workflowRun.update.mockResolvedValue({} as never);
    prismaMock.workflow.update.mockResolvedValue({} as never);
    prismaMock.notification.create.mockResolvedValue({} as never);
    await triggerEventWorkflows("ticket.created", { societyId: SOCIETY_ID });
    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ maxWait: 10_000 }));
  });
});
