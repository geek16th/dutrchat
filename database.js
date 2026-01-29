// database.js - Abstraction complète
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');

class Database {
    constructor() {
        this.dbPath = path.join(__dirname, 'chat.db');
        this.db = new sqlite3.Database(this.dbPath);
        this.initDatabase();
    }

    initDatabase() {
        // Table utilisateurs avec mot de passe chiffré
        this.db.run(`
            CREATE TABLE IF NOT EXISTS utilisateurs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pseudo TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                socket_id TEXT,
                salon_actuel TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_seen TIMESTAMP,
                INDEX idx_pseudo (pseudo),
                INDEX idx_socket_id (socket_id)
            )
        `);

        // Table messages avec timestamp précis
        this.db.run(`
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                salon TEXT NOT NULL,
                pseudo TEXT NOT NULL,
                message TEXT NOT NULL,
                timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
                heure_affichage TEXT,
                is_system INTEGER DEFAULT 0,
                INDEX idx_salon_timestamp (salon, timestamp),
                INDEX idx_pseudo (pseudo)
            )
        `);

        // Table salons
        this.db.run(`
            CREATE TABLE IF NOT EXISTS salons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                nom TEXT UNIQUE NOT NULL,
                description TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        // Table sessions pour tracking
        this.db.run(`
            CREATE TABLE IF NOT EXISTS sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER,
                session_token TEXT UNIQUE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                expires_at TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES utilisateurs(id)
            )
        `);

        // Salons par défaut
        const defaultSalons = [
            ['administration', 'Salon de l\'administration'],
            ['etudiants', 'Salon des étudiants'],
            ['professeurs', 'Salon des professeurs']
        ];

        defaultSalons.forEach(([nom, description]) => {
            this.db.run(
                'INSERT OR IGNORE INTO salons (nom, description) VALUES (?, ?)',
                [nom, description]
            );
        });

        console.log('Base de données initialisée');
    }

    // Méthodes promisifiées
    async run(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.run(sql, params, function(err) {
                if (err) reject(err);
                else resolve(this);
            });
        });
    }

    async get(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });
    }

    async all(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) reject(err);
                else resolve(rows);
            });
        });
    }

    // Gestion des utilisateurs avec mot de passe
    async createUser(pseudo, password) {
        const passwordHash = await bcrypt.hash(password, 10);
        
        try {
            await this.run(
                'INSERT INTO utilisateurs (pseudo, password_hash, last_seen) VALUES (?, ?, datetime("now"))',
                [pseudo, passwordHash]
            );
            return true;
        } catch (error) {
            if (error.message.includes('UNIQUE constraint failed')) {
                throw new Error('Ce pseudo est déjà utilisé');
            }
            throw error;
        }
    }

    async authenticateUser(pseudo, password) {
        const user = await this.get(
            'SELECT id, pseudo, password_hash FROM utilisateurs WHERE pseudo = ?',
            [pseudo]
        );

        if (!user) {
            return { success: false, message: 'Utilisateur non trouvé' };
        }

        const isValid = await bcrypt.compare(password, user.password_hash);
        
        if (isValid) {
            // Mettre à jour last_seen
            await this.run(
                'UPDATE utilisateurs SET last_seen = datetime("now") WHERE id = ?',
                [user.id]
            );
            return { 
                success: true, 
                user: { id: user.id, pseudo: user.pseudo } 
            };
        } else {
            return { success: false, message: 'Mot de passe incorrect' };
        }
    }

    async updateSocketId(userId, socketId) {
        await this.run(
            'UPDATE utilisateurs SET socket_id = ? WHERE id = ?',
            [socketId, userId]
        );
    }

    async updateUserRoom(socketId, salon) {
        await this.run(
            'UPDATE utilisateurs SET salon_actuel = ? WHERE socket_id = ?',
            [salon, socketId]
        );
    }

    async getUserBySocketId(socketId) {
        return await this.get(
            'SELECT id, pseudo, salon_actuel FROM utilisateurs WHERE socket_id = ?',
            [socketId]
        );
    }

    // Gestion des messages
    async saveMessage(salon, pseudo, message, heureAffichage, isSystem = false) {
        // Vérification message vide
        if (!message || message.trim() === '') {
            throw new Error('Le message ne peut pas être vide');
        }

        await this.run(
            `INSERT INTO messages (salon, pseudo, message, heure_affichage, is_system, timestamp) 
             VALUES (?, ?, ?, ?, ?, datetime("now"))`,
            [salon, pseudo, message.trim(), heureAffichage, isSystem ? 1 : 0]
        );

        // Nettoyage anciens messages (garder les 500 derniers par salon)
        await this.run(`
            DELETE FROM messages 
            WHERE salon = ? AND id NOT IN (
                SELECT id FROM (
                    SELECT id FROM messages 
                    WHERE salon = ? 
                    ORDER BY timestamp DESC 
                    LIMIT 500
                )
            )
        `, [salon, salon]);
    }

    async getMessageHistory(salon, limit = 100) {
        const rows = await this.all(`
            SELECT pseudo, message, heure_affichage as heure, 
            datetime(timestamp) as timestamp,
            is_system
            FROM messages 
            WHERE salon = ? 
            ORDER BY timestamp ASC
            LIMIT ?
        `, [salon, limit]);

        return rows.map(row => ({
            pseudo: row.pseudo,
            texte: row.message,
            heure: row.heure,
            timestamp: row.timestamp,
            isSystem: row.is_system === 1
        }));
    }

    // Gestion des salons
    async getSalonsWithUserCount() {
        const rows = await this.all(`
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
                utilisateurs: row.nb_utilisateurs
            };
        });
        return result;
    }

    async getUsersInRoom(room) {
        const rows = await this.all(`
            SELECT pseudo 
            FROM utilisateurs 
            WHERE salon_actuel = ? AND socket_id IS NOT NULL
            ORDER BY pseudo
        `, [room]);

        return rows.map(row => ({ pseudo: row.pseudo }));
    }

    async disconnectUser(socketId) {
        const user = await this.getUserBySocketId(socketId);
        if (user) {
            await this.run(
                'UPDATE utilisateurs SET socket_id = NULL, salon_actuel = NULL WHERE socket_id = ?',
                [socketId]
            );
            return user;
        }
        return null;
    }

    // Récupération des données après redémarrage
    async getActiveUsers() {
        return await this.all(`
            SELECT pseudo, salon_actuel 
            FROM utilisateurs 
            WHERE socket_id IS NOT NULL
            ORDER BY pseudo
        `);
    }

    close() {
        this.db.close();
    }
}

module.exports = Database;