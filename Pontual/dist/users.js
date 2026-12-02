function activePeople() {
  return db.people.filter((person) => person.active !== false);
}

function syncPeopleSelectors() {
  const active = activePeople();
  if (!active.some((item) => item.id === person)) {
    person = role === 'person' ? currentProfile.id : active[0]?.id || '';
  }
  const who = $('#who');
  who.innerHTML = active.length
    ? active.map((item) => `<option value="${esc(item.id)}" ${person === item.id ? 'selected' : ''}>${esc(item.name)}</option>`).join('')
    : '<option value="">Nenhum prestador ativo</option>';
  who.disabled = role === 'person' || !active.length;
  const label = $('#whoLabel');
  if (label) label.hidden = role !== 'admin';
  if (reportPerson && !db.people.some((item) => item.id === reportPerson)) reportPerson = '';
}

function usersPanel() {
  const active = activePeople().length;
  const administrator = db.people.find((item) => item.id === currentProfile.id);
  return `<div class="stats">
    <div class="card stat accent"><span>Prestadores ativos</span><strong>${active}</strong><small>Podem registrar atividades</small></div>
    <div class="card stat"><span>Prestadores inativos</span><strong>${db.people.length - active}</strong><small>Histórico preservado</small></div>
    <div class="card stat"><span>Administrador</span><strong>${esc(administrator?.name || currentProfile.name)}</strong><small>${esc(currentProfile.email)}</small></div>
  </div>
  <section class="card">
    <div class="filters"><div><h2>Cadastros da equipe</h2><p class="muted">Convide prestadores; eles precisam confirmar o e-mail para acessar o sistema.</p></div><button class="primary" id="addUser">+ Convidar prestador</button></div>
    <div class="tablewrap"><table><thead><tr><th>Nome</th><th>E-mail</th><th>E-mail confirmado</th><th>Situação</th><th>Registros</th><th>Ações</th></tr></thead><tbody>
      ${db.people.filter((item) => item.id !== currentProfile.id).map((item) => {
        const setupPending = item.passwordSetupComplete === false;
        const status = !item.emailConfirmed ? 'Aguardando e-mail' : setupPending ? 'Aguardando senha' : item.active === false ? 'Inativo' : 'Ativo';
        return `<tr><td class="name">${esc(item.name)}</td><td>${esc(item.email || 'Não informado')}</td><td>${item.emailConfirmed ? 'Sim' : 'Pendente'}</td><td><span class="chip ${item.active === false ? 'inactive' : ''}">${status}</span></td><td>${db.entries.filter((entry) => entry.person === item.id).length}${db.sessions[item.id] ? ' + em atividade' : ''}</td><td><div class="buttons"><button class="smallbtn" data-user-edit="${esc(item.id)}">Editar</button>${setupPending ? '' : `<button class="smallbtn" data-user-toggle="${esc(item.id)}">${item.active === false ? 'Reativar' : 'Desativar'}</button>`}</div></td></tr>`;
      }).join('') || '<tr><td colspan="6" class="empty">Nenhum prestador cadastrado. Use Convidar prestador para começar.</td></tr>'}
    </tbody></table></div>
    <div class="notice">O convite é enviado por e-mail. A conta só pode entrar após confirmar o endereço e definir uma senha.</div>
    <p class="muted" style="font-size:12px;margin-top:14px">Desativar bloqueia novos acessos e preserva registros e relatórios. Administradores e permissões são controlados no Supabase.</p>
  </section>`;
}

async function savePerson(input, id) {
  if (role !== 'admin') throw Error('Apenas o administrador pode gerenciar prestadores.');
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim().toLowerCase();
  const rate = Number(input.rate);
  const target = Number(input.target);
  if (!name || name.length > 100) throw Error('Informe um nome de até 100 caracteres.');
  if (!Number.isFinite(rate) || rate < 0 || !Number.isFinite(target) || target < 0 || target > 744) {
    throw Error('Informe valores válidos. As horas mensais devem ficar entre 0 e 744.');
  }

  if (!id) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw Error('Informe um e-mail válido.');
    }
    const { data, error } = await supabaseClient.functions.invoke('invite-provider', {
      body: { name, email, rate, target },
    });
    if (error) throw Error(error.message || 'Não foi possível enviar o convite.');
    if (!data?.profile) throw Error('O convite foi enviado, mas o perfil não foi retornado.');
    db.people.push(data.profile);
    audit(`Administrador convidou prestador: ${name} (${email}).`);
    return data.profile;
  }

  const existing = db.people.find((item) => item.id === id);
  if (!existing) throw Error('Cadastro não encontrado.');
  const before = `${existing.name}; R$/hora ${existing.rate}; horas/mês ${existing.target}`;
  Object.assign(existing, { name, rate, target });
  audit(`Administrador atualizou prestador: ${before} → ${name}; R$/hora ${rate}; horas/mês ${target}.`);
  return existing;
}

function changePersonStatus(id) {
  if (role !== 'admin') throw Error('Apenas o administrador pode gerenciar prestadores.');
  const profile = db.people.find((item) => item.id === id);
  if (!profile) throw Error('Cadastro não encontrado.');
  if (profile.passwordSetupComplete === false) {
    throw Error('Este prestador ainda precisa confirmar o e-mail e definir uma senha.');
  }
  if (profile.active !== false && db.sessions[id]) {
    throw Error('Encerre a atividade aberta antes de desativar este prestador.');
  }
  profile.active = profile.active === false;
  audit(`Administrador ${profile.active ? 'reativou' : 'desativou'} prestador: ${profile.name}.`);
  return profile.active;
}

function userForm(id) {
  if (role !== 'admin') return;
  const profile = id ? db.people.find((item) => item.id === id) : null;
  if (id && !profile) return;
  const modal = $('#modal');
  modal.innerHTML = `<form id="userForm">
    <h2>${profile ? 'Editar prestador' : 'Convidar prestador'}</h2>
    <label>Nome<input name="name" required maxlength="100" value="${esc(profile?.name || '')}" placeholder="Nome completo"></label>
    ${profile ? `<label>E-mail<input type="email" value="${esc(profile.email || '')}" disabled></label>` : '<label>E-mail<input name="email" type="email" required maxlength="254" placeholder="nome@empresa.com"></label>'}
    <label>Valor por hora (R$)<input name="rate" type="number" min="0" step="0.01" value="${profile?.rate ?? 0}" required></label>
    <label>Horas combinadas por mês<input name="target" type="number" min="0" max="744" step="0.5" value="${profile?.target ?? 0}" required></label>
    ${profile ? '' : '<div class="notice">O prestador receberá um convite e deverá confirmar o e-mail para ativar o acesso.</div>'}
    <div id="userError" role="alert" class="error"></div>
    <div class="buttons"><button class="primary" type="submit">${profile ? 'Salvar alterações' : 'Enviar convite'}</button><button id="cancelUser" type="button">Cancelar</button></div>
  </form>`;
  modal.showModal();
  $('#cancelUser').onclick = () => modal.close();
  $('#userForm').onsubmit = async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget));
      await savePerson(values, id);
      await save();
      modal.close();
      render();
      toast(profile ? 'Cadastro atualizado.' : 'Convite enviado por e-mail.');
    } catch (error) {
      $('#userError').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
}

function bindUsers() {
  if (role !== 'admin') return;
  $('#addUser')?.addEventListener('click', () => userForm());
  document.querySelectorAll('[data-user-edit]').forEach((button) => {
    button.onclick = () => userForm(button.dataset.userEdit);
  });
  document.querySelectorAll('[data-user-toggle]').forEach((button) => {
    button.onclick = async () => {
      try {
        const id = button.dataset.userToggle;
        const profile = db.people.find((item) => item.id === id);
        if (profile.active !== false && !confirm(`Desativar ${profile.name}? Os registros serão mantidos.`)) return;
        const active = changePersonStatus(id);
        await save();
        render();
        toast(active ? 'Prestador reativado.' : 'Prestador desativado.');
      } catch (error) {
        toast(error.message);
      }
    };
  });
}
