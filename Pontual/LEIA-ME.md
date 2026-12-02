# Pontual — gestão de horas

## Requisitos para ativar o sistema

O aplicativo usa Supabase Auth para autenticação por e-mail confirmado e Supabase Postgres para persistir e proteger os dados. Não existe cadastro público: o administrador inicial é criado no painel do Supabase e os prestadores recebem convites por e-mail.

### 1. Criar e configurar o projeto Supabase

1. Crie um projeto no Supabase.
2. Aplique as migrations na ordem dos nomes. No SQL Editor, execute `20261201000100_initial_schema.sql`, `20261201211758_grant_profiles_service_role.sql`, `20261202000100_password_setup.sql` e `20261202000200_invitation_guard.sql`. Se estiver usando o CLI, `supabase db push` no passo 3 aplica as migrations pendentes.
   A última migration desativa perfis existentes sem registro de convite no Auth. Antes de aplicá-la, confirme que as contas autorizadas foram criadas por convite; contas legítimas criadas por outro meio precisam ser autorizadas individualmente após validar a identidade.
   
3. Configure Auth para exigir confirmação de e-mail, defina o tamanho mínimo da senha como 12 caracteres e desative o cadastro público.
4. Em Auth → URL Configuration, adicione os endereços de redirecionamento usados para confirmar e redefinir senhas. Para desenvolvimento local, adicione `http://localhost:8001/`. Em produção, use somente o domínio HTTPS do aplicativo.
5. Configure um provedor SMTP em Auth → SMTP Settings para que convites e links de confirmação sejam entregues de forma confiável.
6. Convide o administrador inicial em Auth → Users. Antes de ele abrir o link do convite, promova o perfil no SQL Editor, substituindo o endereço:

   ```sql
   update public.profiles
   set role = 'admin', invitation_verified = true
   where lower(email) = lower('admin@empresa.com');
   ```

   Faça essa promoção apenas para a conta administrativa autorizada.

### 2. Configurar a interface

Edite `dist/supabase-config.js` e preencha a URL do projeto e a chave **anon/public**:

```js
window.PONTUAL_SUPABASE_CONFIG = {
  url: 'https://SEU-PROJETO.supabase.co',
  anonKey: 'SUA_CHAVE_ANON_PUBLICA',
};
```

A chave anon/public é apropriada para uso no navegador quando as funções e permissões do banco estão configuradas. **Nunca coloque a chave `service_role` nesse arquivo, no HTML ou em qualquer código enviado ao navegador.**

### 3. Publicar a função de convites

Com Node.js/npm disponível, execute o CLI pelo `npx` (não é necessário instalar o comando globalmente):

```powershell
npx --yes supabase --version
npx --yes supabase link --project-ref SEU_PROJECT_REF
npx --yes supabase db push
npx --yes supabase secrets set APP_ORIGINS=http://localhost:8001,https://SEU-DOMINIO
npx --yes supabase functions deploy invite-provider
```

Se já aplicou as migrations pelo SQL Editor, remova `npx --yes supabase db push` dessa sequência. O prefixo `npx --yes` baixa/executa o CLI quando necessário; por isso, `supabase --version` sem prefixo ainda exige uma instalação global e pode continuar não sendo reconhecido.
O Supabase fornece `SUPABASE_URL`, `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` ao ambiente da Edge Function. Não copie a chave de serviço para o cliente. `APP_ORIGINS` deve conter somente as origens reais do app, separadas por vírgula.

### 4. Abrir localmente

Na pasta `Pontual`, execute:

```powershell
python -m http.server 8001 --directory dist
```

Abra `http://localhost:8001`. A autenticação, confirmação de e-mail, convites e recuperação de senha dependem de internet e da configuração do projeto Supabase.

## Acesso e dados

- O administrador inicial recebe o papel `admin` manualmente; ele convida prestadores pela tela de Usuários.
- Contas novas ficam bloqueadas até confirmar o e-mail, criar uma senha de pelo menos 12 caracteres e confirmá-la. O banco também impede o acesso antes da conclusão dessa etapa.
- Mesmo que o cadastro público do Supabase seja ativado por engano, novos perfis não podem ser ativados sem a marca de convite definida pelo fluxo administrativo confiável. Mantenha o cadastro público desativado como proteção adicional.
- Para autorizar uma conta legítima criada fora do fluxo de convite, valide a identidade e marque somente o e-mail específico no SQL Editor:

  ```sql
  update public.profiles
  set invitation_verified = true
  where lower(email) = lower('conta@empresa.com');
  ```

- Se um prestador foi convidado antes da migration de senha e ainda precisa concluir o cadastro, marque o perfil como pendente no SQL Editor, substituindo o e-mail:

  ```sql
  update public.profiles
  set password_setup_complete = false, active = false, invitation_verified = true
  where lower(email) = lower('prestador@empresa.com')
    and role = 'provider';
  ```

- O login só carrega dados de uma conta ativa, com e-mail confirmado e senha configurada.
- Links de recuperação são temporários e de uso único. Se aparecer `otp_expired`, solicite outro em “Esqueci a senha” e use o link mais recente; a página encerra qualquer sessão anterior em vez de abrir a interface.
- O banco valida o papel e impede que prestadores leiam ou alterem registros de outras pessoas.
- As alterações são sincronizadas no Supabase. Se outra sessão gravar primeiro, o app informa o conflito e pede para recarregar, em vez de sobrescrever silenciosamente os dados.
- Use HTTPS ao publicar o app. O servidor Python serve apenas desenvolvimento local e não deve ser exposto à internet.
- Os dados que já estavam salvos no navegador antigo são preservados nesse navegador, mas não são importados automaticamente para o Supabase. Faça e guarde um backup antes de encerrar o acesso antigo.

## Arquivos principais

- `dist/index.html`: interface do aplicativo.
- `dist/users.js`: gerenciamento e convites de prestadores.
- `dist/supabase-auth.js`: autenticação e sincronização com o banco.
- `dist/supabase-config.js`: URL e chave pública do projeto.
- `supabase/migrations/`: esquema, funções e regras de acesso do banco.
- `supabase/functions/invite-provider/`: função segura para convites enviados pelo administrador.
