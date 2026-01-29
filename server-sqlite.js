// server-sqlite.js - Version SQLite complète
const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');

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

// Configuration SQLite
const dbPath = path.join(__dirname, 'chat_sqlite.db');
let db;

// Initialisation base de données
function initDatabase() {
    return new Promise((resolve, reject) => {
        db = new sqlite3.Database(dbPath, (err) => {
            if (err) {
                console.error('Erreur ouverture SQLite:', err);
                reject(err);
                return;
            }
            
            console.log('SQLite: Connexion établie à', dbPath);
            
            // Activer les clés étrangères et WAL pour meilleures performances
            db.run('PRAGMA foreign_keys = ON');
            db.run('PRAGMA journal_mode = WAL');
            db.run('PRAGMA synchronous = NORMAL');
            db.run('PRAGMA cache_size = -2000'); // 2MB cache
            
            createTables()
                .then(() => resolve())
                .catch(reject);
        });
    });
}

async function createTables() {
    return new Promise((resolve, reject) => {
        // Table utilisateurs
        db.run(`
            CREATE TABLE IF NOT EXISTS utilisateurs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pseudo TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                socket_id TEXT,
                salon_actuel TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_seen TIMESTAMP,
                CHECK(LENGTH(pseudo) >= 3)
            )
        `, (err) => {
            if (err) reject(err);
        });
        
        // Table messages
        db.run(`
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                salon TEXT NOT NULL,
                pseudo TEXT NOT NULL,
                message TEXT NOT NULL,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                heure_affichage TEXT,
                is_system BOOLEAN DEFAULT 0,
                CHECK(LENGTH(message) > 0)
            )
        `, (err) => {
            if (err) reject(err);
        });
        
        // Table salons
        db.run(`
            CREATE TABLE IF NOT EXISTS salons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                nom TEXT UNIQUE NOT NULL,
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `, async (err) => {
            if (err) {
                reject(err);
                return;
            }
            
            // Créer les index
            db.run('CREATE INDEX IF NOT EXISTS idx_utilisateurs_pseudo ON utilisateurs(pseudo)');
            db.run('CREATE INDEX IF NOT EXISTS idx_utilisateurs_socket ON utilisateurs(socket_id)');
            db.run('CREATE INDEX IF NOT EXISTS idx_messages_salon_time ON messages(salon, timestamp)');
            db.run('CREATE INDEX IF NOT EXISTS idx_messages_pseudo ON messages(pseudo)');
            
            // Salons par défaut
            const defaultSalons = [
                ['administration', 'Salon de l\'administration'],
                ['etudiants', 'Salon des étudiants'],
                ['professeurs', 'Salon des professeurs']
            ];
            
            for (const [nom, description] of defaultSalons) {
                db.run(
                    'INSERT OR IGNORE INTO salons (nom, description) VALUES (?, ?)',
                    [nom, description]
                );
            }
            
            // VACUUM pour optimiser
            db.run('VACUUM', (err) => {
                if (err) console.warn('VACUUM warning:', err);
                console.log('SQLite: Base initialisée et optimisée');
                resolve();
            });
        });
    });
}

// Promisification des fonctions SQLite
function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function(err) {
            if (err) reject(err);
            else resolve(this);
        });
    });
}

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

function dbAll(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

// Stockage mémoire
const activeConnections = new Map();

// Utilitaires
function getFormattedTime() {
    const now = new Date();
    return {
        display: now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        iso: now.toISOString(),
        timestamp: now.getTime()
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
            return res.status(400).json({ error: 'Le pseudo doit faire au moins 3 caractères' });
        }
        
        if (password.length < 6) {
            return res.status(400).json({ error: 'Le mot de passe doit faire au moins 6 caractères' });
        }
        
        const passwordHash = await bcrypt.hash(password, 10);
        
        await dbRun(
            'INSERT INTO utilisateurs (pseudo, password_hash, last_seen) VALUES (?, ?, datetime("now"))',
            [pseudo, passwordHash]
        );
        
        res.json({ success: true, message: 'Compte créé avec succès' });
    } catch (error) {
        if (error.message.includes('UNIQUE constraint failed')) {
            res.status(400).json({ error: 'Ce pseudo est déjà utilisé' });
        } else {
            console.error('SQLite erreur inscription:', error);
            res.status(500).json({ error: 'Erreur serveur' });
        }
    }
});

app.post('/api/login', async (req, res) => {
    try {
        const { pseudo, password } = req.body;
        
        if (!pseudo || !password) {
            return res.status(400).json({ error: 'Pseudo et mot de passe requis' });
        }
        
        const user = await dbGet(
            'SELECT id, pseudo, password_hash FROM utilisateurs WHERE pseudo = ?',
            [pseudo]
        );
        
        if (!user) {
            return res.status(401).json({ error: 'Utilisateur non trouvé' });
        }
        
        const isValid = await bcrypt.compare(password, user.password_hash);
        
        if (!isValid) {
            return res.status(401).json({ error: 'Mot de passe incorrect' });
        }
        
        // Mettre à jour last_seen
        await dbRun(
            'UPDATE utilisateurs SET last_seen = datetime("now") WHERE id = ?',
            [user.id]
        );
        
        res.json({ 
            success: true, 
            user: { id: user.id, pseudo: user.pseudo },
            message: 'Connexion réussie'
        });
    } catch (error) {
        console.error('SQLite erreur connexion:', error);
        res.status(500).json({ error: 'Erreur serveur' });
    }
});

// Socket.IO
io.on('connection', (socket) => {
    console.log(`SQLite: Nouvelle connexion: ${socket.id}`);
    
    socket.on('authenticate', async (data) => {
        try {
            const { userId, pseudo } = data;
            
            const user = await dbGet(
                'SELECT id, pseudo FROM utilisateurs WHERE id = ? AND pseudo = ?',
                [userId, pseudo]
            );
            
            if (!user) {
                socket.emit('auth-error', { message: 'Authentification invalide' });
                return;
            }
            
            // Mettre à jour socket_id
            await dbRun(
                'UPDATE utilisateurs SET socket_id = ? WHERE id = ?',
                [socket.id, user.id]
            );
            
            // Stocker en mémoire
            activeConnections.set(socket.id, {
                userId: user.id,
                pseudo: user.pseudo,
                salon: null
            });
            
            console.log(`SQLite: ${user.pseudo} authentifié`);
            
            // Envoyer salons
            const salons = await getSalonsWithUserCount();
            socket.emit('liste-salons', salons);
            
            socket.emit('message-systeme', `Bienvenue ${user.pseudo}!`);
            
        } catch (error) {
            console.error('SQLite erreur auth:', error);
            socket.emit('auth-error', { message: 'Erreur d\'authentification' });
        }
    });
    
    socket.on('rejoindre-salon', async (nomSalon) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData) {
            socket.emit('erreur', { message: 'Vous devez être authentifié' });
            return;
        }
        
        try {
            // Vérifier salon
            const salon = await dbGet(
                'SELECT nom FROM salons WHERE nom = ?',
                [nomSalon]
            );
            
            if (!salon) {
                socket.emit('erreur', { message: 'Salon non trouvé' });
                return;
            }
            
            // Quitter ancien salon
            if (userData.salon) {
                await leaveRoom(socket, userData.salon);
            }
            
            // Rejoindre
            socket.join(nomSalon);
            userData.salon = nomSalon;
            
            await dbRun(
                'UPDATE utilisateurs SET salon_actuel = ? WHERE id = ?',
                [nomSalon, userData.userId]
            );
            
            console.log(`SQLite: ${userData.pseudo} rejoint ${nomSalon}`);
            
            // Historique
            const historique = await getMessageHistory(nomSalon);
            historique.forEach(msg => {
                if (msg.isSystem) {
                    socket.emit('message-systeme', msg.texte);
                } else {
                    socket.emit('message-chat', {
                        pseudo: msg.pseudo,
                        texte: msg.texte,
                        heure: msg.heure,
                        timestamp: msg.timestamp
                    });
                }
            });
            
            // Confirmation
            socket.emit('salon-rejoint', {
                salon: nomSalon,
                nomSalon: nomSalon.charAt(0).toUpperCase() + nomSalon.slice(1)
            });
            
            // Message système
            const time = getFormattedTime();
            await saveMessage(
                nomSalon, 
                'Système', 
                `${userData.pseudo} a rejoint le salon`, 
                time.display, 
                true
            );
            
            socket.to(nomSalon).emit('message-systeme', 
                `${userData.pseudo} a rejoint le salon`
            );
            
            // Liste utilisateurs
            await updateUserList(nomSalon);
            
        } catch (error) {
            console.error('SQLite erreur rejoindre:', error);
            socket.emit('erreur', { message: error.message });
        }
    });
    
    socket.on('nouveau-message', async (message) => {
        const userData = activeConnections.get(socket.id);
        
        if (!userData || !userData.salon) {
            socket.emit('erreur', { message: 'Vous devez rejoindre un salon d\'abord' });
            return;
        }
        
        try {
            // Validation
            if (!message || message.trim() === '') {
                socket.emit('erreur', { message: 'Le message ne peut pas être vide' });
                return;
            }
            
            if (message.length > 2000) {
                socket.emit('erreur', { message: 'Message trop long (max 2000 caractères)' });
                return;
            }
            
            const time = getFormattedTime();
            const messageClean = message.trim();
            
            // Sauvegarder
            await saveMessage(
                userData.salon, 
                userData.pseudo, 
                messageClean, 
                time.display
            );
            
            // Envoyer
            const messageData = {
                pseudo: userData.pseudo,
                texte: messageClean,
                heure: time.display,
                timestamp: time.iso,
                salon: userData.salon
            };
            
            io.to(userData.salon).emit('message-chat', messageData);
            
            console.log(`SQLite message: ${userData.pseudo} dans ${userData.salon}`);
            
        } catch (error) {
            console.error('SQLite erreur message:', error);
            socket.emit('erreur', { message: error.message });
        }
    });
    
    socket.on('quitter-salon', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData && userData.salon) {
            await leaveRoom(socket, userData.salon);
            userData.salon = null;
            
            socket.emit('salon-quitte');
            socket.emit('message-systeme', 'Vous avez quitté le salon');
        }
    });
    
    socket.on('disconnect', async () => {
        const userData = activeConnections.get(socket.id);
        
        if (userData) {
            console.log(`SQLite déconnexion: ${userData.pseudo}`);
            
            if (userData.salon) {
                await leaveRoom(socket, userData.salon, true);
            }
            
            // Nettoyer base
            await dbRun(
                'UPDATE utilisateurs SET socket_id = NULL, salon_actuel = NULL WHERE socket_id = ?',
                [socket.id]
            );
            
            activeConnections.delete(socket.id);
        }
    });
});

// Fonctions SQLite
async function saveMessage(salon, pseudo, message, heureAffichage, isSystem = false) {
    await dbRun(
        `INSERT INTO messages (salon, pseudo, message, heure_affichage, is_system) 
         VALUES (?, ?, ?, ?, ?)`,
        [salon, pseudo, message, heureAffichage, isSystem ? 1 : 0]
    );
    
    // Nettoyer anciens messages
    await dbRun(`
        DELETE FROM messages 
        WHERE salon = ? AND id NOT IN (
            SELECT id FROM messages 
            WHERE salon = ? 
            ORDER BY timestamp DESC 
            LIMIT 500
        )
    `, [salon, salon]);
}

async function getMessageHistory(salon, limit = 100) {
    const rows = await dbAll(`
        SELECT pseudo, message as texte, heure_affichage as heure, 
               datetime(timestamp) as timestamp, is_system
        FROM messages 
        WHERE salon = ? 
        ORDER BY timestamp ASC
        LIMIT ?
    `, [salon, limit]);
    
    return rows.map(row => ({
        pseudo: row.pseudo,
        texte: row.texte,
        heure: row.heure,
        timestamp: row.timestamp,
        isSystem: row.is_system === 1
    }));
}

async function getSalonsWithUserCount() {
    const rows = await dbAll(`
        SELECT s.nom, s.description, 
               COUNT(u.id) as nb_utilisateurs
        FROM salons s
        LEFT JOIN utilisateurs u ON s.nom = u.salon_actuel AND u.socket_id IS NOT NULL
        GROUP BY s.nom, s.description
        ORDER BY s.nom
    `);
    
    const result = {};
    rows.forEach(row => {
        result[row.nom] = {
            nom: row.description,
            utilisateurs: row.nb_utilisateurs || 0
        };
    });
    return result;
}

async function getUsersInRoom(room) {
    const rows = await dbAll(`
        SELECT pseudo 
        FROM utilisateurs 
        WHERE salon_actuel = ? AND socket_id IS NOT NULL
        ORDER BY pseudo
    `, [room]);
    
    return rows.map(row => ({ pseudo: row.pseudo }));
}

async function updateUserList(roomName) {
    const users = await getUsersInRoom(roomName);
    io.to(roomName).emit('liste-utilisateurs-salon', { utilisateurs: users });
}

async function leaveRoom(socket, roomName, isDisconnect = false) {
    const userData = activeConnections.get(socket.id);
    
    if (!userData) return;
    
    socket.leave(roomName);
    
    const time = getFormattedTime();
    const message = isDisconnect 
        ? `${userData.pseudo} s'est déconnecté`
        : `${userData.pseudo} a quitté le salon`;
    
    await saveMessage(roomName, 'Système', message, time.display, true);
    
    socket.to(roomName).emit('message-systeme', message);
    
    await updateUserList(roomName);
}

// Récupération état
async function restoreState() {
    console.log('SQLite: Récupération état...');
    
    const activeUsers = await dbAll(
        'SELECT COUNT(*) as count FROM utilisateurs WHERE socket_id IS NOT NULL'
    );
    
    console.log(`SQLite: ${activeUsers[0].count} utilisateurs actifs avant redémarrage`);
    
    // Nettoyer socket_id
    await dbRun(
        'UPDATE utilisateurs SET socket_id = NULL, salon_actuel = NULL'
    );
    
    console.log('SQLite: État restauré');
}

// Arrêt propre
process.on('SIGINT', async () => {
    console.log('\nSQLite: Arrêt propre...');
    if (db) {
        // Sauvegarde avant fermeture
        await dbRun('PRAGMA wal_checkpoint(FULL)');
        db.close((err) => {
            if (err) console.error('Erreur fermeture SQLite:', err);
            process.exit(0);
        });
    } else {
        process.exit(0);
    }
});

// Démarrer
const PORT = process.env.PORT || 3001; // Port différent pour tester les deux

async function startServer() {
    await initDatabase();
    await restoreState();
    
    server.listen(PORT, () => {
        console.log('========================================');
        console.log('Serveur SQLite démarré');
        console.log(`URL: http://localhost:${PORT}`);
        console.log(`Base: ${dbPath}`);
        console.log('Taille base:', fs.statSync(dbPath).size, 'bytes');
        console.log('Fonctionnalités SQLite:');
        console.log('  ✓ Persistance dans fichier');
        console.log('  ✓ Mots de passe bcrypt');
        console.log('  ✓ WAL journal pour performances');
        console.log('  ✓ Pas de serveur externe');
        console.log('  ✓ Sauvegarde automatique');
        console.log('========================================');
    });
}

startServer().catch(console.error);