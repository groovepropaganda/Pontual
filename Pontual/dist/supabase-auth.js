(function () {
  const config = window.PONTUAL_SUPABASE_CONFIG || {};
  const shell = document.querySelector('.shell');
  db = { people: [], entries: [], sessions: {}, audit: [] };
  const toast = (message) => {
    const node = document.querySelector('#toast');
    node.textContent = message;
    node.hidden = false;
    setTimeout(() => { node.hidden = true; }, 5000);
  };

  shell.hidden = true;
  document.querySelector('.demo')?.remove();
  document.querySelector('.asidefoot').innerHTML = 'Método, verdade<br>e ritmo certo.';

  const style = document.createElement('style');
  style.textContent = `
    .shell[hidden],#authScreen[hidden]{display:none!important}
    .auth-screen{min-height:100vh;display:grid;place-items:center;padding:24px}
    .auth-card{width:min(440px,100%);background:#fff;border:1px solid var(--line);border-radius:14px;padding:32px;box-shadow:0 12px 40px #001a3812}
    .auth-card h1{font-size:26px;margin:0 0 8px}.auth-card form{display:grid;gap:16px;margin-top:24px}
    .auth-card input{width:100%}.auth-actions{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
    .auth-link{border:0;background:transparent;padding:4px;color:#005981;text-decoration:underline}
    .auth-message{min-height:20px}.auth-brand{font-size:12px;letter-spacing:2px;color:#28728f;font-weight:700}
  `;
  document.head.append(style);

  const authRoot = document.createElement('section');
  authRoot.className = 'auth-screen';
  authRoot.id = 'authScreen';
  authRoot.innerHTML = `<div class="auth-card">
    <div class="auth-brand">PONTUAL · GESTÃO DE HORAS</div>
    <h1 id="authTitle">Acesse sua conta</h1>
    <p class="muted" id="authDescription">Entre com o e-mail confirmado e a senha da sua conta.</p>
    <form id="loginForm">
      <label>E-mail<input name="email" type="email" autocomplete="username" required maxlength="254"></label>
      <label>Senha<input name="password" type="password" autocomplete="current-password" required minlength="8"></label>
      <div class="error auth-message" id="authError" role="alert"></div>
      <button class="primary" type="submit">Entrar</button>
      <div class="auth-actions"><span class="muted">Acesso somente por convite.</span><button class="auth-link" id="forgotPassword" type="button">Esqueci a senha</button></div>
    </form>
  </div>`;
  document.body.insertBefore(authRoot, document.body.firstChild);

  if (!config.url || !config.anonKey || !window.supabase?.createClient) {
    document.querySelector('#authError').textContent =
      'O acesso ainda não está configurado. Preencha a URL e a chave pública do projeto Supabase em supabase-config.js.';
    document.querySelector('#loginForm').querySelectorAll('input,button').forEach((item) => { item.disabled = true; });
    return;
  }

  const client = window.supabase.createClient(config.url, config.anonKey);
  window.supabaseClient = client;
  window.currentProfile = null;
  const nativeConfirm = window.confirm.bind(window);
  window.confirm = (message) => nativeConfirm(String(message)
    .replace(/testes atuais deste navegador/gi, 'dados atuais do sistema')
    .replace(/backup dos testes atuais/gi, 'backup atual')
    .replace(/testes atuais/gi, 'dados atuais'));
  let stateRevision = null;
  let persistenceQueue = Promise.resolve();
  let activationPromise = null;
  let activeUserId = null;
  let ready = false;
  let pendingPasswordRecovery = false;
  const storedAuditIds = new Set();
  const initialRender = window.render;

  function setAuthError(message) {
    document.querySelector('#authError').textContent = message || '';
  }

  function showSignIn() {
    shell.hidden = true;
    authRoot.hidden = false;
    window.currentProfile = null;
    activeUserId = null;
    const notice = sessionStorage.getItem('pontualAuthNotice');
    if (notice) {
      setAuthError(notice);
      sessionStorage.removeItem('pontualAuthNotice');
    }
  }

  function cleanText() {
    const replacements = new Map([
      ['Referência mensal de demonstração', 'Referência mensal cadastrada'],
      ['Referência mensal fixa para demonstração. Regras de compensação entre meses serão definidas antes do uso real.', 'Regras de compensação entre meses devem ser definidas pela administração.'],
      ['Os combinados são exemplos editáveis na área administrativa.', 'Os combinados são definidos no cadastro da equipe.'],
      ['Cadastre, edite e organize os prestadores de teste.', 'Cadastre e organize os prestadores da equipe.'],
      ['Acompanhe os ajustes feitos nesta demonstração.', 'Acompanhe os ajustes feitos no sistema.'],
      ['Dados fictícios para testar', 'Prestadores cadastrados'],
      ['Altere os exemplos para simular o fechamento.', 'Altere os valores e combinados conforme necessário.'],
      ['Simulação: mudar o valor/hora recalcula todos os registros do período. Proteção por senha e regras de vigência dos valores ainda não estão implementadas. Não insira dados reais.', 'O valor configurado é aplicado aos registros do período. Revise os valores antes do fechamento.'],
      ['Ainda não há alterações. Registre uma atividade ou corrija um horário para testar.', 'Ainda não há alterações registradas.'],
    ]);
    const walker = document.createTreeWalker(document.querySelector('#main'), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const trimmed = node.nodeValue.trim();
      if (replacements.has(trimmed)) {
        node.nodeValue = node.nodeValue.replace(trimmed, replacements.get(trimmed));
      }
    }

    const roleLabel = document.querySelector('#role')?.closest('label');
    roleLabel?.remove();
    const footer = document.querySelector('#main footer');
    if (footer) {
      footer.innerHTML = `Dados protegidos e sincronizados com o Supabase. ${role === 'admin' ? '<button class="smallbtn" id="backup">Salvar backup</button> <button class="smallbtn" id="restore">Restaurar backup</button><input type="file" id="backupFile" accept=".json,application/json" hidden>' : ''}`;
      document.querySelector('#backup')?.addEventListener('click', window.backupData);
      document.querySelector('#restore')?.addEventListener('click', () => document.querySelector('#backupFile').click());
      document.querySelector('#backupFile')?.addEventListener('change', window.restoreData);
    }
  }

  window.render = function () {
    initialRender();
    cleanText();
    const top = document.querySelector('.top .control');
    if (top && !document.querySelector('#accountActions')) {
      top.insertAdjacentHTML('beforeend', '<div id="accountActions" class="auth-actions"><span class="muted" id="accountEmail"></span><button class="smallbtn" id="signOut">Sair</button></div>');
      document.querySelector('#signOut').addEventListener('click', async () => {
        await persistenceQueue;
        const { error } = await client.auth.signOut();
        if (error) toast(`Não foi possível encerrar a sessão: ${error.message}`);
      });
    }
    if (window.currentProfile) document.querySelector('#accountEmail').textContent = window.currentProfile.email;
    if (window.currentProfile) {
      document.querySelector('#identity').textContent = `${window.currentProfile.name} · ${role === 'admin' ? 'Administrador' : 'Prestador'}`;
    }
  };

  function reportPersistenceError(error) {
    console.error('Falha ao sincronizar com Supabase:', error);
    const conflict = error.code === '40001' || /versão.*alterada|atualizado por outra pessoa/i.test(error.message || '');
    toast(conflict
      ? 'Os dados mudaram em outra sessão. Recarregue a página antes de continuar.'
      : `Falha ao salvar no servidor: ${error.message || 'erro desconhecido'}`);
  }

  async function persistSnapshot(snapshot) {
    const { data, error } = await client.rpc('save_app_data', {
      p_data: snapshot,
      p_expected_revision: stateRevision,
    });
    if (error) throw error;
    if (!data || !Number.isInteger(data.revision)) throw Error('Resposta inválida do servidor ao salvar.');
    stateRevision = data.revision;

    for (const item of snapshot.audit || []) {
      if (!item.id || storedAuditIds.has(item.id)) continue;
      const { error: auditError } = await client.rpc('add_audit_log', {
        p_id: item.id,
        p_text: item.text,
      });
      if (auditError) throw auditError;
      storedAuditIds.add(item.id);
    }
  }

  window.save = function () {
    if (!window.currentProfile || !client) return Promise.resolve();
    const snapshot = JSON.parse(JSON.stringify(db));
    const operation = persistenceQueue.then(() => persistSnapshot(snapshot));
    operation.catch(reportPersistenceError);
    persistenceQueue = operation.catch(() => undefined);
    return operation;
  };

  window.audit = function (text) {
    db.audit.unshift({ id: crypto.randomUUID(), at: new Date().toISOString(), text });
    return window.save();
  };

  window.backupData = function () {
    downloadFile(
      JSON.stringify({ app: 'groove-horas', schemaVersion: 1, createdAt: new Date().toISOString(), data: db }, null, 2),
      'application/json',
      `pontual-backup-${today()}.json`,
    );
    toast('Backup gerado. Guarde o arquivo em local seguro.');
  };

  function showPasswordReset({ invitation = false, completeSetup = false } = {}) {
    shell.hidden = true;
    authRoot.hidden = false;
    document.querySelector('#authTitle').textContent = invitation ? 'Ative sua conta' : 'Defina uma nova senha';
    document.querySelector('#authDescription').textContent = 'Crie uma senha e confirme-a para continuar.';
    document.querySelector('#loginForm').innerHTML = `<label>Nova senha<input name="password" type="password" autocomplete="new-password" required minlength="12"></label>
      <label>Confirme a senha<input name="passwordConfirmation" type="password" autocomplete="new-password" required minlength="12"></label>
      <div class="notice">${completeSetup ? 'E-mail confirmado. A senha deve ter pelo menos 12 caracteres.' : 'Confirme a nova senha. Ela deve ter pelo menos 12 caracteres.'}</div>
      <div class="error auth-message" id="authError" role="alert"></div><button class="primary" type="submit">Confirmar senha</button>`;
    document.querySelector('#loginForm').onsubmit = async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const submit = form.querySelector('[type="submit"]');
      const values = Object.fromEntries(new FormData(form));
      if (values.password !== values.passwordConfirmation) {
        return setAuthError('As senhas não conferem.');
      }
      if (values.password.length < 12) {
        return setAuthError('Use uma senha com pelo menos 12 caracteres.');
      }
      submit.disabled = true;
      setAuthError('');
      try {
        const { error } = await client.auth.updateUser({ password: values.password });
        if (error) throw error;
        if (completeSetup) {
          const { error: setupError } = await client.rpc('complete_password_setup');
          if (setupError) throw setupError;
        }
        sessionStorage.setItem('pontualAuthNotice', invitation
          ? 'Conta ativada. Entre com sua nova senha.'
          : 'Senha atualizada. Entre com sua nova senha.');
        await client.auth.signOut();
        location.replace(location.pathname);
      } catch (error) {
        setAuthError(error.message || 'Não foi possível salvar a senha.');
      } finally {
        submit.disabled = false;
      }
    };
  }

  function showEmailVerification(session) {
    shell.hidden = true;
    authRoot.hidden = false;
    document.querySelector('#authTitle').textContent = 'Confirme seu e-mail';
    document.querySelector('#authDescription').textContent = `Confirme o endereço ${session.user.email} pelo link enviado antes de definir a senha.`;
    document.querySelector('#loginForm').innerHTML = `<div class="error auth-message" id="authError" role="alert"></div>
      <button class="primary" id="resendVerification" type="button">Reenviar verificação</button>
      <button id="verificationSignOut" type="button">Sair</button>`;
    document.querySelector('#resendVerification').onclick = async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const { error } = await client.auth.resend({
          type: 'signup',
          email: session.user.email,
          options: { emailRedirectTo: `${location.origin}${location.pathname}` },
        });
        setAuthError(error ? error.message : 'Se o endereço estiver pendente, enviaremos outro link de verificação.');
      } catch (error) {
        setAuthError(error.message || 'Não foi possível solicitar outro link de verificação.');
      } finally {
        button.disabled = false;
      }
    };
    document.querySelector('#verificationSignOut').onclick = async () => {
      const { error } = await client.auth.signOut();
      if (error) setAuthError(`Não foi possível sair: ${error.message}`);
    };
  }

  async function activate(session, { forcePasswordReset = false, invitation = false } = {}) {
    if (activeUserId === session.user.id && !shell.hidden) return;
    if (activationPromise) return activationPromise;
    activationPromise = (async () => {
      setAuthError('');
      const { data: setup, error: setupError } = await client.rpc('get_auth_setup_status');
      if (setupError) throw setupError;
      if (!setup?.invitationVerified) {
        throw Error('Esta conta não possui um convite válido. Solicite um convite ao administrador.');
      }
      if (!setup?.emailConfirmed) {
        showEmailVerification(session);
        return;
      }
      if (forcePasswordReset || !setup.passwordSetupComplete) {
        showPasswordReset({
          invitation: invitation || !setup.passwordSetupComplete,
          completeSetup: !setup.passwordSetupComplete,
        });
        return;
      }
      if (!setup.active) throw Error('A conta está desativada. Fale com o administrador.');

      const { data: response, error } = await client.rpc('get_app_data');
      if (error) throw error;
      if (!response?.data || !Array.isArray(response.data.people)) {
        throw Error('O servidor retornou dados inválidos.');
      }
      const profile = response.profile;
      if (!profile || !profile.active) throw Error('A conta não está ativa. Fale com o administrador.');
      if (!session.user.email_confirmed_at) throw Error('Confirme seu e-mail pelo link enviado antes de entrar.');

      stateRevision = response.revision;
      db = response.data;
      role = response.role === 'admin' ? 'admin' : 'person';
      person = profile.id;
      window.currentProfile = profile;
      activeUserId = session.user.id;
      storedAuditIds.clear();
      (db.audit || []).forEach((item) => { if (item.id) storedAuditIds.add(item.id); });
      authRoot.hidden = true;
      shell.hidden = false;
      window.render();
    })().catch(async (error) => {
      await client.auth.signOut();
      showSignIn();
      setAuthError(error.message || 'Não foi possível carregar sua conta.');
      throw error;
    }).finally(() => {
      activationPromise = null;
    });
    return activationPromise;
  }

  document.querySelector('#loginForm').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    const values = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    setAuthError('');
    try {
      const { data, error } = await client.auth.signInWithPassword({
        email: values.email.trim(),
        password: values.password,
      });
      if (error) throw error;
      await activate(data.session);
    } catch (error) {
      setAuthError(error.message || 'Não foi possível entrar.');
    } finally {
      submit.disabled = false;
    }
  };

  document.querySelector('#forgotPassword').onclick = async () => {
    const email = document.querySelector('#loginForm [name="email"]').value.trim();
    if (!email) return setAuthError('Informe seu e-mail para receber o link de redefinição.');
    try {
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: `${location.origin}${location.pathname}`,
      });
      setAuthError(error ? error.message : 'Se o endereço estiver cadastrado, enviaremos um link para redefinir a senha.');
    } catch (error) {
      setAuthError(error.message || 'Não foi possível solicitar a redefinição de senha.');
    }
  };

  client.auth.onAuthStateChange((event, session) => {
    if (!ready) {
      if (event === 'PASSWORD_RECOVERY') pendingPasswordRecovery = true;
      return;
    }
    if (event === 'PASSWORD_RECOVERY') {
      if (session) activate(session, { forcePasswordReset: true }).catch((error) => console.error('Falha ao carregar o fluxo de senha:', error));
    } else if (event === 'SIGNED_OUT' || !session) {
      showSignIn();
    } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
      activate(session).catch((error) => console.error('Falha ao carregar o perfil:', error));
    }
  });

  (async () => {
    try {
      const hashParams = new URLSearchParams(location.hash.slice(1));
      const queryParams = new URLSearchParams(location.search);
      const authError = hashParams.get('error') || queryParams.get('error');
      const authErrorCode = hashParams.get('error_code') || queryParams.get('error_code');
      if (authError || authErrorCode) {
        const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
        if (signOutError) console.error('Falha ao encerrar a sessão após erro no link:', signOutError);
        history.replaceState(null, document.title, location.pathname);
        showSignIn();
        setAuthError(authErrorCode === 'otp_expired'
          ? 'Este link expirou ou já foi usado. Solicite um novo em “Esqueci a senha”.'
          : 'Não foi possível validar este link. Solicite um novo e-mail.');
        return;
      }

      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      const hashType = hashParams.get('type');
      const queryType = queryParams.get('type');
      const recoveryLink = hashType === 'recovery'
        || queryType === 'recovery'
        || queryParams.has('code')
        || pendingPasswordRecovery;
      const invitationLink = hashType === 'invite' || queryType === 'invite';
      if (data.session) {
        await activate(data.session, {
          forcePasswordReset: recoveryLink || invitationLink,
          invitation: invitationLink,
        });
      } else if (recoveryLink || invitationLink) {
        showSignIn();
        setAuthError('Este link expirou ou já foi usado. Solicite um novo e-mail.');
      }
      else showSignIn();
    } catch (error) {
      showSignIn();
      setAuthError(error.message || 'Não foi possível conectar ao Supabase.');
    } finally {
      ready = true;
    }
  })();
})();
