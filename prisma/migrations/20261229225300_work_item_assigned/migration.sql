ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'WORK_ITEM_ASSIGNED';
CREATE INDEX "Notification_assignment_history_idx"
ON "Notification" ("userId", "societyId", "type", "createdAt" DESC, "id" DESC);
