import { prisma } from '../src/config/prisma.js';
import { ensureBaseUserAndConfigs, resetDemoCampaigns } from '../src/services/demo.service.js';

async function main() {
  await ensureBaseUserAndConfigs();
  const count = await prisma.campaign.count();
  if (count === 0) {
    await resetDemoCampaigns();
    console.log('Seed inicializado com sucesso (usuário, templates, automações e campanhas demo).');
  } else {
    console.log('Usuário, templates e automações garantidos. Campanhas existentes preservadas.');
  }
}

main()
  .catch((err) => {
    console.error('Erro ao rodar seed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
