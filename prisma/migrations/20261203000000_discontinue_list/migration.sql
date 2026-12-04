-- CreateTable
CREATE TABLE "discontinue_list" (
    "shop" TEXT NOT NULL,
    "skus" TEXT NOT NULL,
    "saved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "saved_by_id" TEXT NOT NULL,
    "saved_by_name" TEXT NOT NULL,

    CONSTRAINT "discontinue_list_pkey" PRIMARY KEY ("shop")
);
