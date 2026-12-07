"use server";
import { safeCommerceNext } from "@/lib/commerce-access";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isShippingComplete } from "@/lib/customers";
import { hashInviteToken } from "@/lib/invites";
import { allowPublic } from "@/lib/ratelimit";
import {
  adminLoginSchema,
  customerLoginSchema,
  inviteAcceptSchema,
} from "@/lib/auth-schemas";

const RATE_MSG = "Muitas tentativas. Aguarde alguns minutos e tente de novo.";

/**
 * Mensagem genérica para erro que veio do banco/auth.
 *
 * As server actions de login são públicas: propagar `error.message` expõe
 * estrutura de schema, política de RLS e detalhes internos a qualquer
 * visitante. O detalhe original vai para o log do servidor.
 */
function dbError(scope: string, error: { message: string }): string {
  console.error(`[auth] ${scope}: ${error.message}`);
  return "Não foi possível concluir agora. Tente novamente em instantes.";
}

/** Migração pendente: detalhe no log do servidor, mensagem limpa no link. */
function migrationMissing(file: string): string {
  console.error(`[auth] migração não aplicada: ${file}`);
  return "Convites indisponíveis no momento. Fale com o leilão para liberar o acesso.";
}

export type AuthFormState = {
  error?: string;
  notice?: string;
  /** Destino pós-login: o cliente navega, sem esperar o destino renderizar. */
  redirectTo?: string;
} | undefined;

/* -------------------------------------------------------------------------- */
/*  Admin: e-mail + senha                                                      */
/* -------------------------------------------------------------------------- */

export async function adminSignIn(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const parsed = adminLoginSchema.safeParse({
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
  });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Informe e-mail e senha.",
    };
  }
  const { email, password } = parsed.data;

  if (!(await allowPublic("admin-signin", email.toLowerCase()))) {
    return { error: RATE_MSG };
  }

  const supabase = await createClient();

  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    return { error: "E-mail ou senha inválidos." };
  }

  return { redirectTo: "/admin" };
}

export async function adminSignOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/login");
}

/* -------------------------------------------------------------------------- */
/*  Cliente: login por senha (celular + senha)                                */
/* -------------------------------------------------------------------------- */

/**
 * Pós-login do cliente: endereço incompleto manda para o cadastro,
 * caso contrário vai direto para o painel.
 */
async function customerLoginDestination(
  supabase: Awaited<ReturnType<typeof createClient>>,
  authUserId: string | undefined,
  returnTo: string = "/painel",
): Promise<string> {
  let nextPath = safeCommerceNext(returnTo);
  if (authUserId) {
    const { data: row } = await supabase
      .from("customers")
      .select(
        "name, email, cpf_cnpj, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state",
      )
      .eq("auth_user_id", authUserId)
      .maybeSingle();

    if (row && !isShippingComplete(row)) nextPath = `/painel/cadastro?next=${encodeURIComponent(nextPath)}`;
  }

  return nextPath;
}

export async function customerSignIn(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const parsed = customerLoginSchema.safeParse({
    phone: String(formData.get("phone") ?? ""),
    password: String(formData.get("password") ?? ""),
  });
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ??
        "Informe um número de WhatsApp válido com DDD.",
    };
  }
  const { phone, password } = parsed.data;

  if (!(await allowPublic("customer-signin", phone))) {
    return { error: RATE_MSG };
  }

  const supabase = await createClient();
  let credentials: {email:string;password:string} | {phone:string;password:string} = {phone,password};
  if (phone.includes("@")) {
    // Cadastros antigos têm Auth somente por telefone. O e-mail funciona como
    // identificador, mas a senha continua validada pelo Supabase na mesma conta.
    const admin = createAdminClient();
    const {data:targets,error:lookupError} = await admin.rpc("customer_email_access_target", {p_email:phone});
    const target = !lookupError && targets?.length === 1 ? targets[0] : null;
    if (target?.auth_user_id) {
      const {data:account,error:accountError} = await admin.auth.admin.getUserById(target.auth_user_id);
      if (accountError || !account.user) return {error:"E-mail, WhatsApp ou senha incorretos."};
      credentials = account.user.phone ? {phone:account.user.phone,password} : {email:phone,password};
    } else {
      credentials = {email:phone,password};
    }
  } else {
    // Contas novas são verificadas por e-mail. O telefone é apenas um alias:
    // a posse do número, sozinha, nunca libera acesso sem a mesma senha.
    const admin = createAdminClient();
    const {data:target,error:lookupError} = await admin.from("customers")
      .select("auth_user_id").eq("phone_e164",phone).maybeSingle();
    if (!lookupError && target?.auth_user_id) {
      const {data:account} = await admin.auth.admin.getUserById(target.auth_user_id);
      if (account.user?.email && !account.user.phone) credentials = {email:account.user.email,password};
    }
  }
  const { data, error } = await supabase.auth.signInWithPassword(credentials);

  if (error) {
    return { error: "E-mail, WhatsApp ou senha incorretos." };
  }

  return {
    redirectTo: await customerLoginDestination(
      supabase,
      data.user?.id,
      safeCommerceNext(formData.get("next")),
    ),
  };
}

/**
 * Procura o usuário auth já existente por telefone.
 * O GoTrue grava `auth.users.phone` sem o "+", então comparamos sem sinal.
 */
async function findAuthUserByPhone(
  admin: ReturnType<typeof createAdminClient>,
  phone: string
): Promise<string | null> {
  const wanted = phone.replace("+", "");
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({
      page,
      perPage: 100,
    });
    if (error || !data) return null;
    const hit = data.users.find((u) => u.phone?.replace("+", "") === wanted);
    if (hit) return hit.id;
    if (data.users.length < 100) return null;
  }
  return null;
}

/**
 * Primeiro acesso via link de convite: valida o token, **consome o convite de
 * forma atômica**, cria (ou atualiza) a conta auth com o telefone já
 * cadastrado, entra na sessão e manda para o cadastro de dados.
 *
 * O consumo vem antes do login de propósito: duas requisições simultâneas com
 * o mesmo link disputam o mesmo `update … where used_at is null` e só uma
 * passa. Se algo entre o consumo e o login falhar, `release()` devolve o link.
 */
export async function acceptCustomerInvite(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const parsed = inviteAcceptSchema.safeParse({
    token: String(formData.get("token") ?? ""),
    password: String(formData.get("password") ?? ""),
    confirm: String(formData.get("confirm") ?? ""),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Confira os dados." };
  }
  const { token, password } = parsed.data;

  if (!(await allowPublic("invite-accept", hashInviteToken(token)))) {
    return { error: RATE_MSG };
  }

  const admin = createAdminClient();

  const { data: invite, error: inviteError } = await admin
    .from("customer_invites")
    .select(
      "id, expires_at, used_at, customer:customers(id, phone_e164, auth_user_id, name, email, cpf_cnpj, address_cep, address_street, address_number, address_complement, address_district, address_city, address_state)",
    )
    .eq("token_hash", hashInviteToken(token))
    .maybeSingle();

  if (inviteError) {
    // Migração 0007 ausente: o nome do arquivo fica no log, não no link do cliente.
    if (inviteError.message.includes("customer_invites")) {
      return { error: migrationMissing("0007_customer_invites.sql") };
    }
    return { error: dbError("ler convite", inviteError) };
  }

  const customer = Array.isArray(invite?.customer)
    ? invite.customer[0]
    : invite?.customer;

  if (!invite || !customer) {
    return { error: "Convite inválido. Peça um novo link ao admin." };
  }
  if (invite.used_at) {
    return { error: "Este convite já foi usado. Peça um novo link ao admin." };
  }
  if (new Date(invite.expires_at) < new Date()) {
    return { error: "Este link expirou. Peça um novo link ao admin." };
  }

  // 1) Consome o convite ANTES de qualquer mutação de conta. Update
  //    condicional é o teste de uso único: só uma requisição ganha.
  const { data: consumed } = await admin
    .from("customer_invites")
    .update({ used_at: new Date().toISOString() })
    .eq("id", invite.id)
    .is("used_at", null)
    .select("id")
    .maybeSingle();
  if (!consumed) {
    return { error: "Este convite já foi usado. Peça um novo link ao admin." };
  }

  const release = async (why: string) => {
    const { error } = await admin
      .from("customer_invites")
      .update({ used_at: null })
      .eq("id", invite.id);
    if (error) {
      console.error(
        `[convite] não foi possível liberar o convite ${invite.id} (${why}): ${error.message}`,
      );
    }
  };

  // 2) Cria (ou atualiza) a conta auth com o telefone já cadastrado.
  let authUserId: string | null = customer.auth_user_id;

  if (authUserId) {
    const { error } = await admin.auth.admin.updateUserById(authUserId, {
      password,
      phone_confirm: true,
    });
    if (error) {
      await release("definir senha");
      return { error: dbError("definir senha", error) };
    }
  } else {
    const { data: created, error: createError } =
      await admin.auth.admin.createUser({
        phone: customer.phone_e164,
        password,
        phone_confirm: true,
      });

    if (createError) {
      // Já existe uma conta com este telefone (ex.: convite anterior).
      if (!/already|exist/i.test(createError.message)) {
        await release("criar acesso");
        return { error: dbError("criar acesso", createError) };
      }
      const existingId = await findAuthUserByPhone(admin, customer.phone_e164);
      if (!existingId) {
        await release("criar acesso (existente)");
        return { error: dbError("criar acesso (existente)", createError) };
      }
      const { error: updateError } = await admin.auth.admin.updateUserById(
        existingId,
        { password, phone_confirm: true },
      );
      if (updateError) {
        await release("definir senha (existente)");
        return { error: dbError("definir senha (existente)", updateError) };
      }
      authUserId = existingId;
    } else {
      authUserId = created.user?.id ?? null;
      if (!authUserId) {
        await release("criar acesso (sem id)");
        return { error: "Não foi possível criar o acesso." };
      }
    }
  }

  // 3) Garante o vínculo customers.auth_user_id (o trigger também faz isso).
  if (customer.auth_user_id !== authUserId) {
    const { error: linkError } = await admin
      .from("customers")
      .update({ auth_user_id: authUserId })
      .eq("id", customer.id);
    if (linkError) {
      await release("vincular cliente");
      return { error: dbError("vincular cliente", linkError) };
    }
  }

  // 4) Entra na sessão com celular + senha. O convite já está consumido, então
  //    um login que falha devolve o link em vez de queimá-lo.
  const supabase = await createClient();
  const { error: signInError } = await supabase.auth.signInWithPassword({
    phone: customer.phone_e164,
    password,
  });
  if (signInError) {
    await release("entrar após convite");
    return { error: dbError("entrar após convite", signInError) };
  }

  return { redirectTo: await customerLoginDestination(supabase, authUserId) };
}

export async function customerSignOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/painel/login");
}

/** Sai de qualquer área sem importar o tipo de conta (tela /sem-acesso). */
export async function endSession(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  revalidatePath("/", "layout");
  redirect("/");
}
