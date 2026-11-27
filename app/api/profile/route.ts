import { apiError, isVerifiedCrew, prepareRequest } from "../_lib";

type ProfileRow = {
  user_id: string;
  email: string;
  display_name: string;
  role: "crew" | "partner" | null;
  airline: string | null;
  base_airport: string | null;
  schedule_tz: string;
  deletion_requested_at: string | null;
};

export async function GET(request: Request) {
  try {
    const context = await prepareRequest(request);
    if (context instanceof Response) return context;
    const profile = await context.db
      .prepare(
        "SELECT user_id, email, display_name, role, airline, base_airport, schedule_tz, deletion_requested_at FROM profiles WHERE user_id = ?",
      )
      .bind(context.user.userId)
      .first<ProfileRow>();
    return Response.json({
      profile: profile && {
        ...profile,
        verified: await isVerifiedCrew(context.db, context.user.userId),
      },
    });
  } catch (error) {
    return apiError(error, "프로필을 불러오지 못했어요.");
  }
}

export async function PUT(request: Request) {
  try {
    const context = await prepareRequest(request);
    if (context instanceof Response) return context;
    const body = (await request.json()) as {
      displayName?: string;
      role?: string;
      scheduleTz?: string;
    };
    const displayName = body.displayName?.trim().normalize("NFC") ?? "";
    const role =
      body.role === "crew" || body.role === "partner" ? body.role : null;
    const scheduleTz =
      body.scheduleTz?.trim() ||
      (role === "crew" ? "Asia/Qatar" : "Asia/Seoul");
    if (!displayName || displayName.length > 20 || !role)
      return Response.json(
        { error: "이름과 역할을 확인해주세요." },
        { status: 422 },
      );
    try {
      new Intl.DateTimeFormat("ko-KR", { timeZone: scheduleTz }).format();
    } catch {
      return Response.json(
        { error: "올바른 시간대를 선택해주세요." },
        { status: 422 },
      );
    }
    // 친구 계정은 승무원이 보낸 초대 코드로 연결된 뒤에만 만들 수 있다
    if (role === "partner") {
      const allowed = await context.db
        .prepare(
          `SELECT 1 FROM profiles me WHERE me.user_id = ? AND (
             me.role = 'partner' OR EXISTS(
               SELECT 1 FROM connections c
               JOIN profiles p ON p.user_id = CASE
                 WHEN c.user_low_id = me.user_id THEN c.user_high_id ELSE c.user_low_id END
               WHERE (c.user_low_id = me.user_id OR c.user_high_id = me.user_id)
                 AND c.status = 'active' AND p.role = 'crew'
             )
           )`,
        )
        .bind(context.user.userId)
        .first();
      if (!allowed)
        return Response.json(
          { error: "승무원에게 받은 초대 코드가 필요해요." },
          { status: 403 },
        );
    }
    const now = new Date().toISOString();
    await context.db
      .prepare(
        `UPDATE profiles SET display_name = ?, role = ?, airline = ?, base_airport = ?, schedule_tz = ?, updated_at = ?, deletion_requested_at = NULL WHERE user_id = ?`,
      )
      .bind(
        displayName,
        role,
        role === "crew" ? "Qatar Airways" : null,
        role === "crew" ? "DOH" : null,
        scheduleTz,
        now,
        context.user.userId,
      )
      .run();
    return GET(request);
  } catch (error) {
    return apiError(error, "프로필을 저장하지 못했어요.");
  }
}
