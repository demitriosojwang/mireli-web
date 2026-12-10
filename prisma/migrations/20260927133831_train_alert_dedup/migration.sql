-- CreateTable
CREATE TABLE "TrainAlert" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "trainId" TEXT NOT NULL,
    "delayMinutes" INTEGER NOT NULL,
    "source" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrainAlert_trainId_fkey" FOREIGN KEY ("trainId") REFERENCES "TrainSchedule" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "TrainAlert_trainId_delayMinutes_key" ON "TrainAlert"("trainId", "delayMinutes");
