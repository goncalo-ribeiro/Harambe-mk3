const { Client, GatewayIntentBits, SlashCommandBuilder, REST, Routes, AttachmentBuilder } = require('discord.js');
const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, VoiceConnectionStatus, getVoiceConnection } = require('@discordjs/voice');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');
require('dotenv').config();

const execPromise = promisify(exec);

// Configuração
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIPS_DIR = path.join(__dirname, 'soundclips');
const CONFIG_FILE = path.join(__dirname, 'user_clips.json');

// Validar variáveis de ambiente
if (!TOKEN || !CLIENT_ID) {
    console.error('❌ ERRO: DISCORD_TOKEN e DISCORD_CLIENT_ID devem estar definidos no ficheiro .env');
    process.exit(1);
}

// Criar diretório para clips se não existir
if (!fs.existsSync(CLIPS_DIR)) {
    fs.mkdirSync(CLIPS_DIR, { recursive: true });
}

// Carregar/Inicializar configurações dos utilizadores
let userClips = {};
if (fs.existsSync(CONFIG_FILE)) {
    userClips = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}

function saveConfig() {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(userClips, null, 2));
}

// Cliente Discord
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages
    ]
});

// Registrar comandos slash (NOVOS)
const commands = [
    new SlashCommandBuilder()
        .setName('hey')
        .setDescription('Configura o teu sound clip personalizado')
        .addAttachmentOption(option =>
            option.setName('clip')
                .setDescription('Ficheiro MP3 (máx. 10s e 5MB)')
                .setRequired(true))
        .addIntegerOption(option =>
            option.setName('volume')
                .setDescription('Volume do clip (0-200%)')
                .setRequired(true)
                .setMinValue(0)
                .setMaxValue(200)),
    
    new SlashCommandBuilder()
        .setName('hey-toggle')
        .setDescription('Ativa ou desativa o teu sound clip')
        .addBooleanOption(option =>
            option.setName('enabled')
                .setDescription('Ativar o sound clip?')
                .setRequired(true))
].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(TOKEN);

// Registrar comandos e limpar antigos
(async () => {
    try {
        console.log('🧹 Limpando comandos antigos...');
        
        // Limpar todos os comandos globais antigos
        await rest.put(
            Routes.applicationCommands(CLIENT_ID),
            { body: [] }
        );
        
        console.log('✅ Comandos antigos removidos!');
        console.log('📝 Registrando novos comandos slash...');
        
        // Registrar novos comandos
        await rest.put(
            Routes.applicationCommands(CLIENT_ID),
            { body: commands }
        );
        
        console.log('✅ Comandos registrados com sucesso!');
    } catch (error) {
        console.error('❌ Erro ao registrar comandos:', error);
    }
})();

// Função para obter duração do áudio
async function getAudioDuration(filePath) {
    try {
        const { stdout } = await execPromise(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`);
        return parseFloat(stdout);
    } catch (error) {
        console.error('Erro ao obter duração:', error);
        return null;
    }
}

// Comando /hey (upload e volume)
async function handleHeyCommand(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const attachment = interaction.options.getAttachment('clip');
    const volume = interaction.options.getInteger('volume');

    // Validações
    if (!attachment.contentType || !attachment.contentType.includes('audio')) {
        return interaction.editReply('❌ Por favor, envia um ficheiro de áudio válido!');
    }

    if (attachment.size > 5 * 1024 * 1024) {
        return interaction.editReply('❌ O ficheiro não pode exceder 5MB!');
    }

    try {
        // Download do ficheiro
        const response = await fetch(attachment.url);
        const buffer = Buffer.from(await response.arrayBuffer());

        const userId = interaction.user.id;
        const tempPath = path.join(CLIPS_DIR, `temp_${userId}.mp3`);
        const finalPath = path.join(CLIPS_DIR, `${userId}.mp3`);

        fs.writeFileSync(tempPath, buffer);

        // Verificar duração
        const duration = await getAudioDuration(tempPath);
        if (duration === null) {
            fs.unlinkSync(tempPath);
            return interaction.editReply('❌ Não foi possível processar o ficheiro de áudio!');
        }

        if (duration > 10) {
            fs.unlinkSync(tempPath);
            return interaction.editReply(`❌ O clip tem ${duration.toFixed(1)}s! Máximo permitido: 10s`);
        }

        // Mover para o ficheiro final
        if (fs.existsSync(finalPath)) {
            fs.unlinkSync(finalPath);
        }
        fs.renameSync(tempPath, finalPath);

        // Salvar ou atualizar configuração
        if (!userClips[userId]) {
            userClips[userId] = {
                volume: volume / 100,
                enabled: true, // Por defeito ativado ao fazer upload
                filename: `${userId}.mp3`
            };
        } else {
            userClips[userId].volume = volume / 100;
            userClips[userId].filename = `${userId}.mp3`;
        }
        
        saveConfig();

        await interaction.editReply(
            `✅ Sound clip configurado com sucesso!\n` +
            `🔊 Volume: ${volume}%\n` +
            `⏱️ Duração: ${duration.toFixed(1)}s\n` +
            `${userClips[userId].enabled ? '✅' : '❌'} Estado: ${userClips[userId].enabled ? 'Ativado' : 'Desativado'}\n\n` +
            `💡 Usa \`/hey-toggle\` para ativar/desativar`
        );
    } catch (error) {
        console.error('Erro ao processar clip:', error);
        await interaction.editReply('❌ Ocorreu um erro ao processar o teu clip!');
    }
}

// Comando /hey-toggle (enable/disable)
async function handleHeyToggleCommand(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const userId = interaction.user.id;
    const enabled = interaction.options.getBoolean('enabled');

    // Verificar se o user tem clip configurado
    if (!userClips[userId] || !fs.existsSync(path.join(CLIPS_DIR, `${userId}.mp3`))) {
        return interaction.editReply(
            '❌ Ainda não tens um sound clip configurado!\n' +
            '💡 Usa `/hey` para fazer upload do teu clip primeiro.'
        );
    }

    // Atualizar estado
    userClips[userId].enabled = enabled;
    saveConfig();

    await interaction.editReply(
        `${enabled ? '✅' : '❌'} Sound clip ${enabled ? 'ativado' : 'desativado'} com sucesso!\n` +
        `🔊 Volume atual: ${Math.round(userClips[userId].volume * 100)}%`
    );
}

// Handler de comandos
client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    try {
        if (interaction.commandName === 'hey') {
            await handleHeyCommand(interaction);
        } else if (interaction.commandName === 'hey-toggle') {
            await handleHeyToggleCommand(interaction);
        }
    } catch (error) {
        console.error('Erro ao processar comando:', error);
        const reply = { content: '❌ Ocorreu um erro ao processar o comando!', ephemeral: true };
        if (interaction.deferred) {
            await interaction.editReply(reply);
        } else {
            await interaction.reply(reply);
        }
    }
});

// Tocar sound clip quando user entra no voice chat
client.on('voiceStateUpdate', async (oldState, newState) => {
    const userId = newState.id;
    
    // Verificar se o user entrou num canal (não estava antes, agora está)
    if (!oldState.channelId && newState.channelId) {
        // Verificar se o user tem clip configurado e ativado
        if (userClips[userId] && userClips[userId].enabled) {
            const clipPath = path.join(CLIPS_DIR, userClips[userId].filename);
            
            if (!fs.existsSync(clipPath)) {
                console.log(`Clip não encontrado para user ${userId}`);
                return;
            }

            try {
                // Conectar ao canal de voz
                const connection = joinVoiceChannel({
                    channelId: newState.channelId,
                    guildId: newState.guild.id,
                    adapterCreator: newState.guild.voiceAdapterCreator,
                    selfDeaf: false,
                    selfMute: false,
                });

                connection.on(VoiceConnectionStatus.Ready, () => {
                    console.log(`Conectado ao canal de voz para tocar clip de ${userId}`);
                });

                // Criar player e resource
                const player = createAudioPlayer();
                const resource = createAudioResource(clipPath, {
                    inlineVolume: true
                });
                
                resource.volume.setVolume(userClips[userId].volume);

                // Tocar o áudio
                player.play(resource);
                connection.subscribe(player);

                // Desconectar quando terminar
                player.on(AudioPlayerStatus.Idle, () => {
                    connection.destroy();
                });

                // Timeout de segurança (15 segundos)
                setTimeout(() => {
                    if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
                        connection.destroy();
                    }
                }, 15000);

            } catch (error) {
                console.error('Erro ao tocar sound clip:', error);
            }
        }
    }
});

client.once('ready', () => {
    console.log(`✅ Bot online como ${client.user.tag}!`);
    console.log(`📁 Diretório de clips: ${CLIPS_DIR}`);
    console.log(`⚙️ ${Object.keys(userClips).length} utilizadores com clips configurados`);
});

client.login(TOKEN);
