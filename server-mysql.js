// server-mysql.js - Version simplifiée et compatible
const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

app.use(express.static('public'));
app.use(express.json());

// Configuration MySQL
const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'hassane',
    password: process.env.DB_PASSWORD || 'alkamane',
    database: process.env.DB_NAME || 'chat',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4'
};

let dbPool;

async function initDatabase() {
    try {
        dbPool = mysql.createPool(dbConfig);
        console.log('✅ Connexion à MySQL établie');
        
        // Créer la base si elle n'existe pas
        await dbPool.query(`CREATE DATABASE IF NOT EXISTS ${dbConfig.database}`);
        await dbPool.query(`USE ${dbConfig.database}`);
        
        // Créer les tables
        await createTables();
        
        console.log('✅ Base de données initialisée');
        return true;
    } catch (error) {
        console.error('❌ Erreur initialisation MySQL:', error.message);
        console.log('\n💡 Essayez de créer la base manuellement:');
        console.log('   1. mysql -u root -p');
        console.log('   2. CREATE DATABASE chat_app;');
        console.log('   3. USE chat_app;');
        console.log('   4. Voir structure dans reset-mysql.js');
        process.exit(1);
    }
}

async function createTables() {
    // Table utilisateurs
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS utilisateurs (
            id INT AUTO_INCREMENT PRIMARY KEY,
            pseudo VARCHAR(50) UNIQUE NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            socket_id VARCHAR(100),
            salon_actuel VARCHAR(50),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            last_seen TIMESTAMP NULL,
            INDEX idx_pseudo (pseudo),
            INDEX idx_socket_id (socket_id)
        )
    `);
    
    // Table messages - Syntaxe simplifiée
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS messages (
            id INT AUTO_INCREMENT PRIMARY KEY,
            salon VARCHAR(50) NOT NULL,
            pseudo VARCHAR(50) NOT NULL,
            message TEXT NOT NULL,
            heure_affichage VARCHAR(10),
            timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            is_system BOOLEAN DEFAULT FALSE,
            INDEX idx_salon (salon),
            INDEX idx_timestamp (timestamp)
        )
    `);
    
    // Table salons
    await dbPool.query(`
        CREATE TABLE IF NOT EXISTS salons (
            id INT AUTO_INCREMENT PRIMARY KEY,
            nom VARCHAR(50) UNIQUE NOT NULL,
            description VARCHAR(255),
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);
    
    // Salons par défaut
    const defaultSalons = [
        ['administration', 'Salon de l\'administration'],
        ['etudiants', 'Salon des étudiants'],
        ['professeurs', 'Salon des professeurs']
    ];
    
    for (const [nom, description] of defaultSalons) {
        await dbPool.query(
            'INSERT IGNORE INTO salons (nom, description) VALUES (?, ?)',
            [nom, description]
        );
    }
    
    // Vérifier/ajouter colonnes manquantes
    await checkAndAddColumns();
}

async function checkAndAddColumns() {
    try {
        // Vérifier colonne heure_affichage
        const [columns] = await dbPool.query(`
            SHOW COLUMNS FROM messages LIKE 'heure_affichage'
        `);
        
        if (columns.length === 0) {
            console.log('➕ Ajout colonne heure_affichage...');
            await dbPool.query(`
                ALTER TABLE messages 
                ADD COLUMN heure_affichage VARCHAR(10)
            `);
        }
        
        // Vérifier colonne is_system
        const [systemCol] = await dbPool.query(`
            SHOW COLUMNS FROM messages LIKE 'is_system'
        `);
        
        if (systemCol.length === 0) {
            console.log('➕ Ajout colonne is_system...');
            await dbPool.query(`
                ALTER TABLE messages 
                ADD COLUMN is_system BOOLEAN DEFAULT FALSE
            `);
        }
    } catch (error) {
        console.log('ℹ️  Vérification colonnes:', error.message);
    }
}

// Stockage mémoire
const activeConnections = new Map();

// Utilitaires
function getFormattedTime() {
    const now = new Date();
    return {
        display: now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        iso: now.toISOString()
    };
}

// API REST
app.post('/api/register', async (req, res) => {
    try {
        const { pseudo, password } = req.body;
        
        if (!pseudo || !password) {
            return res.status(400).json({ error: 'Pseudo et mot de passe requis' });
        }
        
        if (pseudo.length < 3) {
            return res.status(400).json({ error: 'Pseudo trop court (min 3 caractères)' });
        }
        
        if (password.length < 6) {
            return res.status(400).json({ error: 'Mot de passe trop court (min 6 caractères)' });
        }
        
        const passwordHash = await bcrypt.hash(password, 10);
        
        await dbPool.query(
            'INSERT INTO utilisateurs (pseudo, password_hash, last_seen) VALUES (?, ?, NOW())',
            [pseudo, passwordHash]
        );
        
        res.json({ success: true, message: 'Compte créé' });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            res.status(400).json({ error: 'Pseudo déjà utilisé' });
        } else {
            console.error('Erreur inscription:', error);
            res.status(500).json({ error: 'Erreur serveur' });
        }
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const { pseudo, password } = req.body;
        
        if (!pseudo || !password) {
            return res.status(400).json({ error: 'Champs requis' });
        }
        
        const [rows] = await dbPool.query(
            'SELECT id, pseudo, password_hash FROM utilisateurs WHERE pseudo = ?',
            [pseudo]
        );
        
        if (rows.length === 0) {
            return res.status(401).json({ error: 'Utilisateur inconnu' });
        }
        
        const user = rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        
        if (!isValid) {
            return res.status(401).json({ error: 'Mot de passe incorrect' });
        }
        
        await dbPool.query(
            'UPDATE utilisateurs SET last_seen = NOW() WHERE id = ?',
            [user.id]
        );
        
        res.json({ 
            success: true, 
            user: { id: user.id, pseudo: user.pseudo }
        });
    } catch (error) {
        console.error('Erreur connexion:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Socket.IO
io.on('connection', (socket) => {
    console.log(`🔌 Nouveau client: ${socket.id}`);
    
    socket.on('authenticate', async (data) => {
        try {
            const { userId, pseudo } = data;
            
            const [rows] = await dbPool.query(
                'SELECT id, pseudo FROM utilisateurs WHERE id = ? AND pseudo = ?',
                [userId, pseudo]
            );
            
            if (rows.length === 0) {
                socket.emit('auth-error', 'Authentification échouée');
                return;
            }
            
            const user = rows[0];
            
            await dbPool.query(
                'UPDATE utilisateurs SET socket_id = ? WHERE id = ?',
                [socket.id, user.id]
            );
            
            activeConnections.set(socket.id, {
                userId: user.id,
                pseudo: user.pseudo,
                salon: null
            });
            
            console.log(`✅ ${user.pseudo} authentifié`);
            
            const salons = await getSalons();
            socket.emit('liste-salons', salons);
            
        } catch (error) {
            console.error('Erreur auth:', error);
            socket.emit('auth-error', 'Erreur authentification');
        }
    });
    
    socket.on('rejoindre-salon', async (nomSalon) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData) {
            socket.emit('erreur', 'Authentification requise');
            return;
        }
        
        try {
            // Quitter ancien salon
            if (userData.salon) {
                await quitterSalon(socket, userData.salon);
            }
            
            // Rejoindre nouveau
            socket.join(nomSalon);
            userData.salon = nomSalon;
            
            await dbPool.query(
                'UPDATE utilisateurs SET salon_actuel = ? WHERE id = ?',
                [nomSalon, userData.userId]
            );
            
            console.log(`📨 ${userData.pseudo} rejoint ${nomSalon}`);
            
            // Historique
            const historique = await getHistorique(nomSalon);
            historique.forEach(msg => {
                socket.emit('message-chat', {
                    pseudo: msg.pseudo,
                    texte: msg.message,
                    heure: msg.heure_affichage
                });
            });
            
            socket.emit('salon-rejoint', {
                salon: nomSalon,
                nomSalon: nomSalon.charAt(0).toUpperCase() + nomSalon.slice(1)
            });
            
            // Message système
            const time = getFormattedTime();
            await sauvegarderMessage(
                nomSalon, 
                'Système', 
                `${userData.pseudo} a rejoint le salon`, 
                time.display, 
                true
            );
            
            socket.to(nomSalon).emit('message-systeme', 
                `${userData.pseudo} a rejoint le salon`
            );
            
            await mettreAJourUtilisateurs(nomSalon);
            
        } catch (error) {
            console.error('Erreur rejoindre:', error);
            socket.emit('erreur', error.message);
        }
    });
    
    socket.on('nouveau-message', async (message) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData || !userData.salon) {
            socket.emit('erreur', 'Rejoignez un salon d\'abord');
            return;
        }
        
        try {
            if (!message || message.trim() === '') {
                socket.emit('erreur', 'Message vide interdit');
                return;
            }
            
            const time = getFormattedTime();
            const messageClean = message.trim();
            
            await sauvegarderMessage(
                userData.salon, 
                userData.pseudo, 
                messageClean, 
                time.display
            );
            
            const messageData = {
                pseudo: userData.pseudo,
                texte: messageClean,
                heure: time.display,
                salon: userData.salon
            };
            
            io.to(userData.salon).emit('message-chat', messageData);
            
            console.log(`💬 ${userData.pseudo} (${userData.salon}): ${messageClean}`);
            
        } catch (error) {
            console.error('Erreur message:', error);
            socket.emit('erreur', 'Erreur envoi');
        }
    });
    
    socket.on('quitter-salon', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData && userData.salon) {
            await quitterSalon(socket, userData.salon);
            userData.salon = null;
            
            socket.emit('salon-quitte');
            socket.emit('message-systeme', 'Salon quitté');
        }
    });
    
    socket.on('disconnect', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData) {
            console.log(`🔌 ${userData.pseudo} déconnecté`);
            
            if (userData.salon) {
                await quitterSalon(socket, userData.salon, true);
            }
            
            await dbPool.query(
                'UPDATE utilisateurs SET socket_id = NULL, salon_actuel = NULL WHERE socket_id = ?',
                [socket.id]
            );
            
            activeConnections.delete(socket.id);
        }
    });
});

// Fonctions utilitaires
async function sauvegarderMessage(salon, pseudo, message, heureAffichage, isSystem = false) {
    await dbPool.query(
        `INSERT INTO messages (salon, pseudo, message, heure_affichage, is_system) 
         VALUES (?, ?, ?, ?, ?)`,
        [salon, pseudo, message, heureAffichage, isSystem]
    );
}

async function getHistorique(salon, limit = 50) {
    const [rows] = await dbPool.query(`
        SELECT pseudo, message, heure_affichage
        FROM messages 
        WHERE salon = ? 
        ORDER BY timestamp ASC
        LIMIT ?
    `, [salon, limit]);
    
    return rows;
}

async function getSalons() {
    const [rows] = await dbPool.query(`
        SELECT s.nom, s.description, 
               COUNT(u.id) as utilisateurs
        FROM salons s
        LEFT JOIN utilisateurs u ON s.nom = u.salon_actuel AND u.socket_id IS NOT NULL
        GROUP BY s.nom, s.description
    `);
    
    const result = {};
    rows.forEach(row => {
        result[row.nom] = {
            nom: row.description,
            utilisateurs: row.utilisateurs || 0
        };
    });
    return result;
}

async function mettreAJourUtilisateurs(salon) {
    const [rows] = await dbPool.query(`
        SELECT pseudo 
        FROM utilisateurs 
        WHERE salon_actuel = ? AND socket_id IS NOT NULL
        ORDER BY pseudo
    `, [salon]);
    
    const utilisateurs = rows.map(row => ({ pseudo: row.pseudo }));
    io.to(salon).emit('liste-utilisateurs-salon', { utilisateurs });
}

async function quitterSalon(socket, salon, estDeconnexion = false) {
    const userData = activeConnections.get(socket.id);
    
    if (!userData) return;
    
    socket.leave(salon);
    
    const time = getFormattedTime();
    const message = estDeconnexion 
        ? `${userData.pseudo} déconnecté`
        : `${userData.pseudo} a quitté le salon`;
    
    await sauvegarderMessage(salon, 'Système', message, time.display, true);
    
    socket.to(salon).emit('message-systeme', message);
    
    await mettreAJourUtilisateurs(salon);
}

// API de vérification
app.get('/api/status', async (req, res) => {
    try {
        const [tables] = await dbPool.query('SHOW TABLES');
        const [users] = await dbPool.query('SELECT COUNT(*) as count FROM utilisateurs');
        const [messages] = await dbPool.query('SELECT COUNT(*) as count FROM messages');
        
        res.json({
            status: 'OK',
            database: dbConfig.database,
            tables: tables.map(t => t[`Tables_in_${dbConfig.database}`]),
            stats: {
                users: users[0].count,
                messages: messages[0].count,
                connections: activeConnections.size
            }
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Démarrer
const PORT = 3000;

async function startServer() {
    await initDatabase();
    
    server.listen(PORT, () => {
        console.log('\n========================================');
        console.log('🚀 Serveur MySQL démarré');
        console.log(`🌐 http://localhost:${PORT}`);
        console.log(`🗄️  Base: ${dbConfig.database}@${dbConfig.host}`);
        console.log('========================================');
        console.log('\n📋 Fonctionnalités:');
        console.log('  ✓ Messages persistants après redémarrage');
        console.log('  ✓ Heures précises des messages');
        console.log('  ✓ Validation messages vides');
        console.log('  ✓ Mots de passe chiffrés (bcrypt)');
        console.log('  ✓ Compatible Wireshark');
        console.log('\n🔍 Vérification: http://localhost:3000/api/status');
    });
}

startServer().catch(console.error);